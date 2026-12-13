"use server";

import {
  addCalendarBlock,
  appointmentMeetingUrl,
  blockRangeFromLocal,
  deleteCalendarBlock,
  bookAppointmentForContact,
  deleteBookingMenu,
  saveBookingMenu,
  type BookingMenuInput,
  createCalendar,
  deleteCalendar,
  disconnectCalendar,
  listCalendarMembers,
  pushAppointment,
  reassignAppointment,
  rescheduleAppointment,
  setAppointmentStatus,
  setCalendarStatus,
  updateCalendar,
  updateCalendarNotifications,
  saveCalendarTeam,
  type AppointmentStatus,
  type CalendarInput,
  UserFacingError,
} from "@asr/core";
import { isYmd } from "@asr/core/appointment-view";
import { zonedTimeToUtc } from "@asr/core/availability";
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

export async function saveCalendarAction(subAccountId: string, calendarId: string, data: Parameters<typeof updateCalendar>[3]): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await requireModule(subAccountId, "calendars");
    await asUser((tx) => updateCalendar(tx, subAccountId, calendarId, data));
    revalidatePath(base(subAccountId));
    return null;
  });
}

/** Creates a booking menu (no `menuId`) or saves one (docs/CALENDARS.md "Booking menus"). */
export async function saveBookingMenuAction(subAccountId: string, menuId: string | null, input: BookingMenuInput): Promise<DataResult<{ id: string }>> {
  return runDataAction(async () => {
    const ctx = await requireModule(subAccountId, "calendars");
    const id = await asUser((tx) => saveBookingMenu(tx, { agencyId: ctx.agency.id, subAccountId }, input, menuId ?? undefined));
    revalidatePath(base(subAccountId));
    return { id };
  });
}

export async function deleteBookingMenuAction(subAccountId: string, menuId: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await requireModule(subAccountId, "calendars");
    if (!(await asUser((tx) => deleteBookingMenu(tx, subAccountId, menuId)))) throw new UserFacingError("Booking menu not found, or you can't delete it.");
    revalidatePath(base(subAccountId));
    return null;
  });
}

/**
 * "Block off time" in the calendar view (docs/CALENDARS.md "Blocking off time"): a calendar or a team member, on a date
 * in the account's time zone, for some hours or whole days.
 */
export async function addCalendarBlockAction(
  subAccountId: string,
  input: { calendarId?: string | null; userId?: string | null; title?: string | null; date: string; endDate?: string | null; allDay?: boolean; from?: string | null; to?: string | null },
): Promise<DataResult<{ id: string }>> {
  return runDataAction(async () => {
    const ctx = await requireModule(subAccountId, "calendars");
    const range = blockRangeFromLocal(input, ctx.subAccount.timezone);
    const id = await asUser((tx) => addCalendarBlock(tx, { agencyId: ctx.agency.id, subAccountId }, { calendarId: input.calendarId || null, userId: input.userId || null, title: input.title, ...range }));
    revalidatePath(base(subAccountId));
    return { id };
  });
}

export async function deleteCalendarBlockAction(subAccountId: string, blockId: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await requireModule(subAccountId, "calendars");
    if (!(await asUser((tx) => deleteCalendarBlock(tx, subAccountId, blockId)))) throw new UserFacingError("That blocked time is gone, or you can't remove it.");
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

export async function setAppointmentStatusAction(subAccountId: string, appointmentId: string, status: AppointmentStatus, reason?: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await requireModule(subAccountId, "calendars");
    await asUser((tx) => setAppointmentStatus(tx, subAccountId, appointmentId, status, typeof reason === "string" ? reason : null));
    // Keep the connected Google / Outlook calendar in step (adds or removes the event).
    await withService(getDatabase(), (tx) => pushAppointment(tx, appointmentId));
    revalidatePath(base(subAccountId));
    return null;
  });
}

/** The team moves a booking: `date` (YYYY-MM-DD) and `time` (HH:MM) are in the client account's time zone. */
export async function rescheduleAppointmentAction(subAccountId: string, appointmentId: string, date: string, time: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    const ctx = await requireModule(subAccountId, "calendars");
    if (!isYmd(date) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new UserFacingError("Pick a date and time.");
    const startsAt = zonedTimeToUtc(date, time, ctx.subAccount.timezone);
    const { moved } = await asUser((tx) => rescheduleAppointment(tx, { subAccountId, userId: ctx.userId }, appointmentId, startsAt));
    // Move the event in the connected Google / Outlook calendar (and the Zoom meeting) too.
    if (moved) await withService(getDatabase(), (tx) => pushAppointment(tx, appointmentId, fetch, { moved: true }));
    revalidatePath(base(subAccountId));
    return null;
  });
}

/** The people a round robin booking can be with: its calendar's team. */
export async function appointmentHostOptionsAction(subAccountId: string, calendarId: string): Promise<DataResult<{ userId: string; name: string }[]>> {
  return runDataAction(async () => {
    await requireModule(subAccountId, "calendars");
    const rows = await asUser((tx) => listCalendarMembers(tx, calendarId));
    return rows.map((r) => ({ userId: r.userId, name: r.name || r.email || "Team member" }));
  });
}

/**
 * The team changes who a round robin booking is with. The Google / Outlook event and the Zoom meeting move to the new
 * person when they were in the previous person's own calendar or Zoom; `linkChanged` says the visitor's meeting link changed.
 */
export async function reassignAppointmentAction(subAccountId: string, appointmentId: string, hostUserId: string): Promise<DataResult<{ changed: boolean; linkChanged: boolean }>> {
  return runDataAction(async () => {
    const ctx = await requireModule(subAccountId, "calendars");
    if (!/^[0-9a-f-]{36}$/i.test(hostUserId)) throw new UserFacingError("Pick who it's with.");
    const { changed, meetingUrl } = await asUser((tx) => reassignAppointment(tx, { subAccountId, userId: ctx.userId }, appointmentId, hostUserId));
    if (!changed) return { changed, linkChanged: false };
    await withService(getDatabase(), (tx) => pushAppointment(tx, appointmentId, fetch, { rehost: true }));
    const now = await asUser((tx) => appointmentMeetingUrl(tx, subAccountId, appointmentId));
    revalidatePath(base(subAccountId));
    return { changed, linkChanged: !!meetingUrl && now !== meetingUrl };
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

/**
 * The team books an appointment for a contact: `date` (YYYY-MM-DD) and `time` (HH:MM) in the client account's time
 * zone. Needs "Book and move appointments" (calendars.book).
 */
export async function bookAppointmentAction(subAccountId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const ctx = await requireModule(subAccountId, "calendars");
    if (ctx.level !== "platform_admin" && !ctx.permissions.includes("calendars.book")) throw new UserFacingError("You don't have permission to book appointments.");
    const date = formText(form, "date");
    const time = formText(form, "time");
    if (!isYmd(date) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new UserFacingError("Pick a date and time.");
    const every = formText(form, "repeatEvery");
    const { appointmentIds, calendarName } = await asUser((tx) =>
      bookAppointmentForContact(tx, { subAccountId, userId: ctx.userId }, {
        calendarId: formText(form, "calendarId"),
        contactId: formText(form, "contactId"),
        startsAt: zonedTimeToUtc(date, time, ctx.subAccount.timezone),
        hostUserId: formText(form, "hostUserId") || null,
        notes: formText(form, "notes"),
        sendConfirmation: form.get("sendConfirmation") === "on",
        durationMinutes: formText(form, "durationMinutes") || null,
        repeat: every ? { every: every as never, times: Number(formText(form, "repeatTimes")) } : null,
      }),
    );
    // Add them to the connected Google / Outlook calendar (and make the Meet or Zoom link when the calendar asks for one).
    for (const id of appointmentIds) {
      await withService(getDatabase(), (tx) => pushAppointment(tx, id)).catch((e) => console.error("calendar sync failed", e instanceof Error ? e.message : "error"));
    }
    revalidatePath(base(subAccountId));
    revalidatePath(`/s/${subAccountId}/contacts/${formText(form, "contactId")}`);
    return { message: appointmentIds.length > 1 ? `Booked "${calendarName}" ${appointmentIds.length} times.` : `Booked "${calendarName}".` };
  });
}
