"use server";

import { cancelManagedAppointment, getManagedAppointment, pushAppointment, rescheduleManagedAppointment } from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import { revalidatePath } from "next/cache";
import { runDataAction, type DataResult } from "@/lib/actions";
import { loadBookingCalendar } from "@/lib/page-forms";

/** The visitor cancels through their signed link (checked before any service call). */
export async function cancelBookingAction(token: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    const db = getDatabase();
    const id = await withService(db, (tx) => cancelManagedAppointment(tx, token));
    // Remove it from the connected Google / Outlook calendar (never fails the cancellation).
    await withService(db, (tx) => pushAppointment(tx, id));
    revalidatePath(`/book/manage/${token}`);
    return null;
  });
}

/** The visitor moves their booking to another open time. */
export async function rescheduleBookingAction(token: string, startsAt: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    const db = getDatabase();
    const appt = await withService(db, (tx) => getManagedAppointment(tx, token));
    if (!appt) throw new Error("bad token");
    const cal = await loadBookingCalendar(appt.calendarId);
    if (!cal) throw new Error("calendar gone");
    const toBusy = (list: [string, string][]) => list.map(([s, e]) => ({ start: new Date(s), end: new Date(e) }));
    const team = cal.team.map((m) => ({ id: m.id, weeklyHours: m.weeklyHours, busy: toBusy(m.busy) }));
    const { id } = await withService(db, (tx) => rescheduleManagedAppointment(tx, token, startsAt, cal, toBusy(cal.busy), appt, team));
    await withService(db, (tx) => pushAppointment(tx, id, fetch, { moved: true }));
    revalidatePath(`/book/manage/${token}`);
    return null;
  });
}
