import { appointments, calendars, contacts, type UserTx } from "@asr/db";
import { and, asc, eq, gte, lt, sql } from "drizzle-orm";
import { z } from "zod";
import { DEFAULT_WEEKLY_HOURS, isSlotOpen, WEEKDAYS, type AvailabilitySettings, type Busy } from "./availability";
import { calendarNotifications } from "./calendar-notifications";
import { isPermissionDenied, UserFacingError } from "./errors";

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use HH:MM");
const weeklyHoursSchema = z
  .partialRecord(z.enum(WEEKDAYS), z.array(z.object({ start: hhmm, end: hhmm })).max(4))
  .superRefine((v, ctx) => {
    for (const [day, ranges] of Object.entries(v)) {
      const sorted = [...(ranges ?? [])].sort((a, b) => a.start.localeCompare(b.start));
      sorted.forEach((r, i) => {
        if (r.end <= r.start) ctx.addIssue({ code: "custom", message: `${day}: ${r.start}–${r.end} ends before it starts` });
        if (i > 0 && r.start < sorted[i - 1]!.end) ctx.addIssue({ code: "custom", message: `${day}: times overlap` });
      });
    }
  });

function validTimeZone(tz: string) {
  try {
    new Intl.DateTimeFormat("en", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export const calendarInput = z.object({
  name: z.string().trim().min(1, "Name the calendar").max(120),
  description: z.string().trim().max(1000).nullable(),
  durationMinutes: z.coerce.number().int().min(5).max(480),
  slotIntervalMinutes: z.coerce.number().int().min(5).max(480),
  bufferMinutes: z.coerce.number().int().min(0).max(240),
  minNoticeMinutes: z.coerce.number().int().min(0).max(43200),
  maxDaysAhead: z.coerce.number().int().min(1).max(365),
  timezone: z.string().refine(validTimeZone, "Unknown time zone"),
  weeklyHours: weeklyHoursSchema,
  blockedDates: z.array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).max(200),
  location: z.string().trim().max(500).nullable(),
  confirmationMessage: z.string().trim().max(1000).nullable(),
  tags: z.array(z.string().trim().min(1).max(50)).max(20),
  blockedTags: z.array(z.string().trim().min(1).max(50)).max(20).default([]),
});
export type CalendarInput = z.infer<typeof calendarInput>;

export async function listCalendars(tx: UserTx, subAccountId: string) {
  return tx
    .select({
      id: calendars.id,
      name: calendars.name,
      durationMinutes: calendars.durationMinutes,
      status: calendars.status,
      upcoming: sql<number>`(select count(*)::int from ${appointments} a where a.calendar_id = calendars.id and a.status = 'booked' and a.starts_at > now())`,
    })
    .from(calendars)
    .where(eq(calendars.subAccountId, subAccountId))
    .orderBy(asc(calendars.name));
}

export async function getCalendar(tx: UserTx, subAccountId: string, calendarId: string) {
  const [row] = await tx
    .select()
    .from(calendars)
    .where(and(eq(calendars.subAccountId, subAccountId), eq(calendars.id, calendarId)));
  return row ?? null;
}

export async function createCalendar(tx: UserTx, scope: { agencyId: string; subAccountId: string; userId: string; timezone?: string }, name: string) {
  try {
    const [row] = await tx
      .insert(calendars)
      .values({
        agencyId: scope.agencyId,
        subAccountId: scope.subAccountId,
        name: calendarInput.shape.name.parse(name),
        timezone: scope.timezone && validTimeZone(scope.timezone) ? scope.timezone : "Asia/Kolkata",
        weeklyHours: DEFAULT_WEEKLY_HOURS,
        ownerUserId: scope.userId,
      })
      .returning({ id: calendars.id });
    return row!.id;
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("Only admins can create calendars.");
    throw error;
  }
}

export async function updateCalendar(tx: UserTx, subAccountId: string, calendarId: string, input: z.input<typeof calendarInput>) {
  const data = calendarInput.parse(input);
  try {
    await tx
      .update(calendars)
      .set(data)
      .where(and(eq(calendars.subAccountId, subAccountId), eq(calendars.id, calendarId)));
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("Only admins can change calendar settings.");
    throw error;
  }
}

/** Saves the booking messages and manage-link rules (admins / managers, like the rest of the calendar). */
export async function updateCalendarNotifications(tx: UserTx, subAccountId: string, calendarId: string, input: unknown) {
  const data = calendarNotifications.parse(input);
  if ((data.whatsapp === "api") && !data.confirmTemplate?.name && !data.reminderTemplate?.name) throw new UserFacingError("Pick an approved WhatsApp template for the confirmation or the reminders, or choose another way to send.");
  const rows = await tx
    .update(calendars)
    .set({ notifications: { ...data, reminders: [...new Set(data.reminders)].sort((a, b) => b - a) } })
    .where(and(eq(calendars.subAccountId, subAccountId), eq(calendars.id, calendarId)))
    .returning({ id: calendars.id })
    .catch((error) => {
      if (isPermissionDenied(error)) throw new UserFacingError("You can't change this calendar.");
      throw error;
    });
  if (!rows.length) throw new UserFacingError("You can't change this calendar.");
}

export async function setCalendarStatus(tx: UserTx, subAccountId: string, calendarId: string, status: "active" | "paused") {
  await tx
    .update(calendars)
    .set({ status: z.enum(["active", "paused"]).parse(status) })
    .where(and(eq(calendars.subAccountId, subAccountId), eq(calendars.id, calendarId)));
}

export async function deleteCalendar(tx: UserTx, subAccountId: string, calendarId: string) {
  await tx.delete(calendars).where(and(eq(calendars.subAccountId, subAccountId), eq(calendars.id, calendarId)));
}

export const APPOINTMENT_STATUSES = ["booked", "cancelled", "completed", "no_show"] as const;
export type AppointmentStatus = (typeof APPOINTMENT_STATUSES)[number];

export async function listAppointments(tx: UserTx, subAccountId: string, range: { from: Date; to: Date; calendarId?: string; contactId?: string }) {
  const where = [eq(appointments.subAccountId, subAccountId), gte(appointments.startsAt, range.from), lt(appointments.startsAt, range.to)];
  if (range.calendarId) where.push(eq(appointments.calendarId, range.calendarId));
  if (range.contactId) where.push(eq(appointments.contactId, range.contactId));
  return tx
    .select({
      id: appointments.id,
      startsAt: appointments.startsAt,
      endsAt: appointments.endsAt,
      status: appointments.status,
      notes: appointments.notes,
      source: appointments.source,
      calendarId: appointments.calendarId,
      calendarName: calendars.name,
      timezone: calendars.timezone,
      contactId: appointments.contactId,
      contactName: sql<string | null>`nullif(trim(concat_ws(' ', ${contacts.firstName}, ${contacts.lastName})), '')`,
      contactEmail: contacts.email,
      contactPhone: contacts.phone,
    })
    .from(appointments)
    .innerJoin(calendars, eq(calendars.id, appointments.calendarId))
    .leftJoin(contacts, eq(contacts.id, appointments.contactId))
    .where(and(...where))
    .orderBy(asc(appointments.startsAt))
    .limit(500);
}

export async function setAppointmentStatus(tx: UserTx, subAccountId: string, appointmentId: string, status: AppointmentStatus) {
  try {
    await tx
      .update(appointments)
      .set({ status: z.enum(APPOINTMENT_STATUSES).parse(status) })
      .where(and(eq(appointments.subAccountId, subAccountId), eq(appointments.id, appointmentId)));
  } catch (error) {
    if ((error as { cause?: { code?: string } }).cause?.code === "23P01") throw new UserFacingError("That time is now taken by another booking.");
    throw error;
  }
}

// ── Public booking ──────────────────────────────────────────────────────────────────

export type PublicCalendar = AvailabilitySettings & {
  id: string;
  subAccountId: string;
  name: string;
  description: string | null;
  location: string | null;
  confirmationMessage: string | null;
  status: string;
  businessName: string;
  branding: { primaryColor?: string; logoUrl?: string };
};

/** For visitors (withAnon). */
export async function getPublicCalendar(tx: UserTx, calendarId: string): Promise<PublicCalendar | null> {
  if (!/^[0-9a-f-]{36}$/i.test(calendarId)) return null;
  const rows = await tx.execute<Record<string, unknown>>(sql`select * from app.get_public_calendar(${calendarId})`);
  const r = rows[0];
  if (!r) return null;
  return {
    id: r.id as string,
    subAccountId: r.sub_account_id as string,
    name: r.name as string,
    description: r.description as string | null,
    durationMinutes: r.duration_minutes as number,
    slotIntervalMinutes: r.slot_interval_minutes as number,
    bufferMinutes: r.buffer_minutes as number,
    minNoticeMinutes: r.min_notice_minutes as number,
    maxDaysAhead: r.max_days_ahead as number,
    timezone: r.timezone as string,
    weeklyHours: (r.weekly_hours as AvailabilitySettings["weeklyHours"]) ?? {},
    blockedDates: (r.blocked_dates as string[]) ?? [],
    location: r.location as string | null,
    confirmationMessage: r.confirmation_message as string | null,
    status: r.status as string,
    businessName: r.business_name as string,
    branding: (r.branding as PublicCalendar["branding"]) ?? {},
  };
}

export async function getBusyTimes(tx: UserTx, calendarId: string, from: Date, to: Date): Promise<Busy[]> {
  const rows = await tx.execute<{ starts_at: string | Date; ends_at: string | Date }>(
    sql`select * from app.calendar_busy(${calendarId}, ${from.toISOString()}::timestamptz, ${to.toISOString()}::timestamptz)`,
  );
  return rows.map((r) => ({ start: new Date(r.starts_at), end: new Date(r.ends_at) }));
}

export const bookingInput = z.object({
  startsAt: z.iso.datetime({ offset: true }),
  name: z.string().trim().min(1, "Enter your name").max(120),
  email: z.string().trim().toLowerCase().pipe(z.email("Enter a valid email")),
  phone: z.string().trim().max(40).refine((v) => v === "" || v.replace(/\D/g, "").length >= 7, "Enter a valid phone number"),
  notes: z.string().trim().max(2000),
});

/** Books a slot for a visitor (withAnon). Re-checks the slot against opening hours and bookings. */
export async function bookAppointment(tx: UserTx, calendarId: string, input: z.input<typeof bookingInput>, extraBusy: Busy[] = []) {
  const data = bookingInput.parse(input);
  const cal = await getPublicCalendar(tx, calendarId);
  if (!cal || cal.status !== "active") throw new UserFacingError("This calendar isn't taking bookings right now.");
  const start = new Date(data.startsAt);
  const busy = await getBusyTimes(tx, calendarId, new Date(start.getTime() - 86_400_000), new Date(start.getTime() + 86_400_000));
  if (!isSlotOpen(cal, [...busy, ...extraBusy], start)) throw new UserFacingError("That time isn't available any more. Please pick another.");
  const [first, ...rest] = data.name.split(/\s+/);
  let appointmentId: string;
  try {
    const [row] = await tx.execute<{ id: string }>(
      sql`select app.book_appointment(${calendarId}, ${start.toISOString()}::timestamptz, ${JSON.stringify({ first_name: first, last_name: rest.join(" "), email: data.email, phone: data.phone })}::jsonb, ${data.notes}) as id`,
    );
    appointmentId = row!.id;
  } catch (error) {
    const code = (error as { cause?: { code?: string } }).cause?.code;
    if (code === "23P01") throw new UserFacingError("Someone just booked that time. Please pick another.");
    if (code === "22023") throw new UserFacingError("That time can't be booked. Please pick another.");
    if (code === "P0003") throw new UserFacingError("We can't take this booking online. Please contact us directly.");
    throw error;
  }
  return { calendar: cal, start, appointmentId };
}
