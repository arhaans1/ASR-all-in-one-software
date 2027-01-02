import { agencyMembers, appointments, type BookingAnswer, type BookingQuestion, calendarMembers, calendars, contacts, products, profiles, subAccountMembers, subAccounts, type UserTx } from "@asr/db";
import { and, asc, eq, gte, inArray, isNotNull, lt, notInArray, sql } from "drizzle-orm";
import { z } from "zod";
import { appointmentHost } from "./appointment-host";
import { bookingLengths, countSeats, DEFAULT_WEEKLY_HOURS, everyoneFreeAt, isSlotOpen, membersFreeAt, WEEKDAYS, withLength, type AvailabilitySettings, type Busy, type DateHours, type TeamMember, type WeeklyHours } from "./availability";
import { calendarNotifications } from "./calendar-notifications";
import { isPermissionDenied, UserFacingError } from "./errors";
import { storedPhone } from "./phone";

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use HH:MM");
const rangesSchema = z.array(z.object({ start: hhmm, end: hhmm })).max(4);
function checkRanges(v: Record<string, { start: string; end: string }[] | undefined>, ctx: z.RefinementCtx) {
  for (const [day, ranges] of Object.entries(v)) {
    const sorted = [...(ranges ?? [])].sort((a, b) => a.start.localeCompare(b.start));
    sorted.forEach((r, i) => {
      if (r.end <= r.start) ctx.addIssue({ code: "custom", message: `${day}: ${r.start}–${r.end} ends before it starts` });
      if (i > 0 && r.start < sorted[i - 1]!.end) ctx.addIssue({ code: "custom", message: `${day}: times overlap` });
    });
  }
}
const weeklyHoursSchema = z.partialRecord(z.enum(WEEKDAYS), rangesSchema).superRefine(checkRanges);
const isRealDate = (ymd: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return false;
  const d = new Date(`${ymd}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === ymd;
};
/** Past dates no longer matter; dropping them keeps the list (max 200) from filling up. */
function dropPastDates<T>(v: Record<string, T>, now = new Date()): Record<string, T> {
  const cutoff = new Date(now.getTime() - 2 * 86_400_000).toISOString().slice(0, 10);
  return Object.fromEntries(Object.entries(v).filter(([d]) => d >= cutoff));
}
/** Date-specific hours: YYYY-MM-DD → ranges that replace that day's weekly hours ([] = closed). */
export const dateHoursSchema = z
  .record(z.string(), rangesSchema)
  .superRefine((v, ctx) => {
    const bad = Object.keys(v).find((d) => !isRealDate(d));
    if (bad) ctx.addIssue({ code: "custom", message: `${bad}: Not a real date (use YYYY-MM-DD)` });
    if (Object.keys(v).length > 200) ctx.addIssue({ code: "custom", message: "Up to 200 dates" });
    checkRanges(v, ctx);
  })
  .transform((v) => Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)).map(([d, r]) => [d, [...r].sort((x, y) => x.start.localeCompare(y.start))])) as DateHours);

/** Extra questions on the booking form. */
export const bookingQuestionsSchema = z
  .array(
    z.object({
      id: z.string().regex(/^[a-z0-9]{1,12}$/, "Question id: up to 12 lowercase letters or digits"),
      label: z.string().trim().min(1, "Write the question").max(200),
      kind: z.enum(["text", "long", "choice"]),
      required: z.boolean().default(false),
      options: z.array(z.string().trim().min(1).max(100)).max(20).default([]),
    }),
  )
  .max(10, "Up to 10 questions")
  .superRefine((qs, ctx) => {
    const ids = new Set<string>();
    for (const q of qs) {
      if (ids.has(q.id)) ctx.addIssue({ code: "custom", message: "Two questions have the same id" });
      ids.add(q.id);
      if (q.kind === "choice" && q.options.length < 2) ctx.addIssue({ code: "custom", message: `"${q.label}": give at least two choices` });
      if (q.kind === "choice" && new Set(q.options).size !== q.options.length) ctx.addIssue({ code: "custom", message: `"${q.label}": the same choice twice` });
    }
  })
  .transform((qs) => qs.map((q): BookingQuestion => ({ ...q, options: q.kind === "choice" ? q.options : [] })));

/** Checks a visitor's answers against the calendar's questions; returns them with each question's wording. */
export function checkBookingAnswers(questions: BookingQuestion[], answers: Record<string, string>): BookingAnswer[] {
  const out: BookingAnswer[] = [];
  for (const q of questions) {
    const value = (answers[q.id] ?? "").trim();
    if (!value) {
      if (q.required) throw new UserFacingError(`Please answer: ${q.label}`);
      continue;
    }
    if (value.length > (q.kind === "long" ? 2000 : 500)) throw new UserFacingError(`Your answer to "${q.label}" is too long.`);
    if (q.kind === "choice" && !q.options.includes(value)) throw new UserFacingError(`Pick one of the choices for: ${q.label}`);
    out.push({ id: q.id, label: q.label, value });
  }
  return out;
}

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
  /** The gap after each appointment, in minutes. */
  bufferMinutes: z.coerce.number().int().min(0).max(240),
  /** The gap before each appointment (empty = the same as the gap after). Left out = unchanged. */
  bufferBeforeMinutes: z
    .preprocess((v) => (v === "" ? null : v), z.coerce.number().int("Use whole minutes").min(0, "From 0 minutes").max(240, "Keep the gap before under 4 hours").nullable())
    .optional(),
  minNoticeMinutes: z.coerce.number().int().min(0).max(43200),
  maxDaysAhead: z.coerce.number().int().min(1).max(365),
  timezone: z.string().refine(validTimeZone, "Unknown time zone"),
  weeklyHours: weeklyHoursSchema,
  blockedDates: z.array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).max(200),
  /** Left out = unchanged. */
  dateHours: dateHoursSchema.optional(),
  /** Left out = unchanged. */
  bookingQuestions: bookingQuestionsSchema.optional(),
  location: z.string().trim().max(500).nullable(),
  confirmationMessage: z.string().trim().max(1000).nullable(),
  /** Free bookings: the https page the visitor goes to once booked (empty = show the confirmation). Left out = unchanged. */
  redirectUrl: z
    .preprocess((v) => (typeof v === "string" && !v.trim() ? null : v), z.string().trim().max(500, "Keep the link under 500 characters").nullable())
    .refine((v) => v == null || /^https:\/\/[^\s/]+\.[^\s]+$/.test(v), "The page after booking must be a full https:// link")
    .optional(),
  tags: z.array(z.string().trim().min(1).max(50)).max(20),
  blockedTags: z.array(z.string().trim().min(1).max(50)).max(20).default([]),
  meetingLink: z.string().default("none").pipe(z.enum(["none", "google_meet", "zoom"], "Choose a meeting link option")),
  /** "Auto-record meetings": the notetaker joins every booking with a Google Meet link (docs/NOTETAKER.md). Left out = unchanged. */
  autoRecordMeetings: z.boolean().optional(),
  /** The person on the public booking page: name and https photo (empty = none). Left out = unchanged. */
  hostName: z.preprocess((v) => (typeof v === "string" && !v.trim() ? null : v), z.string().trim().max(120, "Keep the host's name under 120 characters").nullable()).optional(),
  hostPhotoUrl: z
    .preprocess((v) => (typeof v === "string" && !v.trim() ? null : v), z.string().trim().max(1000).nullable())
    .refine((v) => v == null || /^https:\/\/\S+$/.test(v), "The host's photo must be a full https:// link")
    .optional(),
  /** Paid bookings: a one-time product (empty = free). Left out = unchanged. */
  productId: z.preprocess((v) => (v === "" ? null : v), z.uuid().nullable()).optional(),
  /** Group bookings: people who can book the same time (1 = one booking per time). Left out = unchanged. */
  seatsPerSlot: z.coerce.number().int().min(1, "At least 1 person per time").max(500, "Up to 500 people per time").optional(),
  /** Most bookings a day on the booking page (empty = no limit). Left out = unchanged. */
  maxPerDay: z
    .preprocess((v) => (v === "" || v === 0 || v === "0" ? null : v), z.coerce.number().int().min(1, "At least 1 booking a day").max(100, "Up to 100 bookings a day").nullable())
    .optional(),
  /** The calendar's colour in the Calendar view, "#rrggbb" (empty = the next one in the palette). Left out = unchanged. */
  color: z
    .preprocess((v) => (typeof v === "string" ? v.trim().toLowerCase() || null : v), z.string().regex(/^#[0-9a-f]{6}$/, "Pick a colour like #4f46e5").nullable())
    .optional(),
  /**
   * The title of the event made in a connected calendar and of the Zoom meeting, with fields like {{contact.name}}
   * (empty = "<calendar name>: <contact name>"). Left out = unchanged.
   */
  eventTitle: z
    .preprocess((v) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim() || null : v), z.string().max(200, "Keep the event title under 200 characters").nullable())
    .optional(),
  /** "Send calendar invite to the person who booked" (docs/CALENDARS.md "Calendar invites"). Left out = unchanged. */
  inviteBooker: z.boolean().optional(),
  /** Extra invitees: addresses that get a copy of every booking, as free time; a list, or typed with commas. Left out = unchanged. */
  extraInvitees: z
    .preprocess(
      (v) => {
        const list = typeof v === "string" ? v.split(/[\s,;]+/) : v;
        return Array.isArray(list) ? [...new Set(list.map((x) => (typeof x === "string" ? x.trim().toLowerCase() : x)).filter((x) => x !== ""))] : list;
      },
      z
        .array(z.string().max(320, "Extra invitees: an address is too long").regex(/^[^@\s<>"]+@[^@\s<>"]+\.[^@\s<>"]+$/, { error: (i) => `Extra invitees: "${String(i.input).slice(0, 80)}" isn't an email address` }))
        .max(20, "Up to 20 extra invitees"),
    )
    .optional(),
  /** "Look busy": the share of each day's open times (0 to 50 %) the booking page hides. Left out = unchanged. */
  lookBusyPercent: z.preprocess((v) => (v === "" ? 0 : v), z.coerce.number().int("Use a whole number").min(0, "From 0 %").max(50, "Hide at most 50 % of the times")).optional(),
  /**
   * Lengths to choose from: other lengths in minutes visitors can pick (e.g. "60, 90"), up to 4; empty = only the
   * calendar's length. Left out = unchanged.
   */
  durationOptions: z
    .preprocess(
      (v) => {
        const list = typeof v === "string" ? v.split(/[\s,]+/).filter(Boolean) : v;
        return Array.isArray(list) && list.length === 0 ? null : list;
      },
      z
        .array(z.coerce.number({ message: "Lengths are minutes, like 60, 90" }).int("Lengths are whole minutes").min(5, "Each length is at least 5 minutes").max(480, "Each length is up to 480 minutes"))
        .max(4, "Up to 4 other lengths")
        .nullable(),
    )
    .optional(),
});
export type CalendarInput = z.infer<typeof calendarInput>;

export async function listCalendars(tx: UserTx, subAccountId: string) {
  return tx
    .select({
      id: calendars.id,
      name: calendars.name,
      durationMinutes: calendars.durationMinutes,
      status: calendars.status,
      bookingQuestions: calendars.bookingQuestions,
      seatsPerSlot: calendars.seatsPerSlot,
      color: calendars.color,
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
  const data = calendarInput.parse(input.dateHours ? { ...input, dateHours: dropPastDates(input.dateHours) } : input);
  if (data.productId) {
    const [p] = await tx.select({ billing: products.billing, status: products.status }).from(products).where(and(eq(products.subAccountId, subAccountId), eq(products.id, data.productId)));
    if (!p || p.status !== "active") throw new UserFacingError("Pick an active product from Payments.");
    if (p.billing !== "one_time") throw new UserFacingError("Bookings are paid with a one-time product, not a subscription or instalments.");
  }
  const seats = data.seatsPerSlot ?? (await getCalendar(tx, subAccountId, calendarId))?.seatsPerSlot ?? 1;
  await assertSeats(tx, calendarId, seats, data.meetingLink, data.seatsPerSlot !== undefined);
  if (data.durationOptions) {
    // The calendar's own length is always offered; the others are kept once each, shortest first.
    const others = [...new Set(data.durationOptions)].filter((m) => m !== data.durationMinutes).sort((a, b) => a - b);
    data.durationOptions = others.length ? others : null;
    if (others.length && seats > 1) throw new UserFacingError("Lengths to choose from work with one booking per time, not group bookings.");
  } else if (data.durationOptions === undefined && seats > 1) {
    // Turning a calendar into a group one clears its other lengths.
    data.durationOptions = null;
  }
  try {
    await tx
      .update(calendars)
      .set(data)
      .where(and(eq(calendars.subAccountId, subAccountId), eq(calendars.id, calendarId)));
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("Only admins can change calendar settings.");
    if (isSeatsCheck(error)) throw new UserFacingError(SEATS_ROUND_ROBIN);
    throw error;
  }
}

/** Group bookings: no per-booking meeting links, and not fewer seats than a coming time already has. */
async function assertSeats(tx: UserTx, calendarId: string, seats: number, meetingLink: string, changing: boolean) {
  if (seats > 1 && meetingLink !== "none") {
    throw new UserFacingError('Group bookings would give each person their own meeting link. Put one shared link in Location and choose "No automatic meeting link".');
  }
  if (!changing) return;
  const [busiest] = await tx.execute<{ n: number }>(sql`
    select count(*)::int as n from ${appointments} a
    where a.calendar_id = ${calendarId} and a.status in ('booked', 'pending_payment') and a.starts_at > now()
    group by a.starts_at, a.ends_at order by 1 desc limit 1`);
  if (busiest && busiest.n > seats) {
    throw new UserFacingError(`A coming time already has ${busiest.n} bookings. Set at least ${busiest.n} people per time, or move or cancel some bookings first.`);
  }
}

/** Group bookings: how many people can book the same time (1 = one booking per time). */
export async function setCalendarSeats(tx: UserTx, subAccountId: string, calendarId: string, seats: number) {
  const n = calendarInput.shape.seatsPerSlot.unwrap().safeParse(seats);
  if (!n.success) throw new UserFacingError(n.error.issues[0]?.message ?? "Give a number of people from 1 to 500.");
  const cal = await getCalendar(tx, subAccountId, calendarId);
  if (!cal) throw new UserFacingError("No calendar with that id in this client account.");
  await assertSeats(tx, calendarId, n.data, cal.meetingLink, true);
  const rows = await tx
    .update(calendars)
    .set({ seatsPerSlot: n.data })
    .where(and(eq(calendars.subAccountId, subAccountId), eq(calendars.id, calendarId)))
    .returning({ id: calendars.id })
    .catch((error) => {
      if (isPermissionDenied(error)) throw new UserFacingError("Only admins can change calendar settings.");
      if (isSeatsCheck(error)) throw new UserFacingError(SEATS_ROUND_ROBIN);
      throw error;
    });
  if (!rows.length) throw new UserFacingError("Only admins can change calendar settings.");
  return n.data;
}

const SEATS_ROUND_ROBIN = "Group bookings (more than one person per time) work on one-person calendars, not round robin.";
const isSeatsCheck = (error: unknown) => {
  const c = (error as { cause?: { code?: string; constraint_name?: string; constraint?: string } }).cause;
  return c?.code === "23514" && (c.constraint_name ?? c.constraint) === "calendars_seats_check";
};

const isLeadPipelineMissing = (error: unknown) => {
  const c = (error as { cause?: { code?: string; constraint_name?: string; constraint?: string } }).cause;
  return c?.code === "23503" && (c.constraint_name ?? c.constraint) === "calendars_lead_pipeline_fk";
};

/** Replaces the calendar's booking questions. */
export async function setCalendarBookingQuestions(tx: UserTx, subAccountId: string, calendarId: string, input: unknown) {
  const parsed = bookingQuestionsSchema.safeParse(input);
  if (!parsed.success) throw new UserFacingError(parsed.error.issues[0]?.message ?? "Check the questions.");
  const rows = await tx
    .update(calendars)
    .set({ bookingQuestions: parsed.data })
    .where(and(eq(calendars.subAccountId, subAccountId), eq(calendars.id, calendarId)))
    .returning({ id: calendars.id })
    .catch((error) => {
      if (isPermissionDenied(error)) throw new UserFacingError("Only admins can change calendar settings.");
      throw error;
    });
  if (!rows.length) throw new UserFacingError("No calendar with that id that you can change.");
  return parsed.data;
}

/** Sets (or with `ranges` null, removes) the hours for one date, leaving the other dates as they are. */
export async function setCalendarDateHours(tx: UserTx, subAccountId: string, calendarId: string, date: string, ranges: { start: string; end: string }[] | null) {
  const cal = await getCalendar(tx, subAccountId, calendarId);
  if (!cal) throw new UserFacingError("No calendar with that id in this client account.");
  const next: Record<string, { start: string; end: string }[]> = { ...cal.dateHours };
  if (ranges) next[date] = ranges;
  else delete next[date];
  const parsed = dateHoursSchema.safeParse(dropPastDates(next));
  if (!parsed.success) throw new UserFacingError(parsed.error.issues[0]?.message ?? "Check the date and times.");
  const rows = await tx
    .update(calendars)
    .set({ dateHours: parsed.data })
    .where(and(eq(calendars.subAccountId, subAccountId), eq(calendars.id, calendarId)))
    .returning({ id: calendars.id })
    .catch((error) => {
      if (isPermissionDenied(error)) throw new UserFacingError("Only admins can change calendar settings.");
      throw error;
    });
  if (!rows.length) throw new UserFacingError("Only admins can change calendar settings.");
  return parsed.data;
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

/** Statuses people can set ("pending_payment", a paid booking not paid yet, is set by the database only). */
export const APPOINTMENT_STATUSES = ["booked", "cancelled", "completed", "no_show"] as const;
export type AppointmentStatus = (typeof APPOINTMENT_STATUSES)[number];

const hostId = appointmentHost("appointments", "calendars");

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
      cancelReason: appointments.cancelReason,
      answers: appointments.answers,
      source: appointments.source,
      calendarId: appointments.calendarId,
      calendarName: calendars.name,
      timezone: calendars.timezone,
      contactId: appointments.contactId,
      contactName: sql<string | null>`nullif(trim(concat_ws(' ', ${contacts.firstName}, ${contacts.lastName})), '')`,
      contactEmail: contacts.email,
      contactPhone: contacts.phone,
      assignedUserId: hostId,
      meetingProvider: appointments.meetingProvider,
      meetingHostUserId: appointments.meetingHostUserId,
      assignedName: sql<string | null>`(select coalesce(nullif(p.full_name, ''), p.email) from ${profiles} p where p.id = ${hostId})`,
    })
    .from(appointments)
    .innerJoin(calendars, eq(calendars.id, appointments.calendarId))
    .leftJoin(contacts, eq(contacts.id, appointments.contactId))
    .where(and(...where))
    .orderBy(asc(appointments.startsAt))
    .limit(500);
}

/** `reason` (optional) is saved with a cancellation; any other status clears it. */
export async function setAppointmentStatus(tx: UserTx, subAccountId: string, appointmentId: string, status: AppointmentStatus, reason?: string | null) {
  const next = z.enum(APPOINTMENT_STATUSES).parse(status);
  const why = (reason ?? "").trim().slice(0, 500) || null;
  try {
    const rows = await tx
      .update(appointments)
      .set(next === "cancelled" ? { status: next, ...(why ? { cancelReason: why } : {}) } : { status: next, cancelReason: null })
      .where(and(eq(appointments.subAccountId, subAccountId), eq(appointments.id, appointmentId)))
      .returning({ id: appointments.id });
    return rows.length > 0;
  } catch (error) {
    if ((error as { cause?: { code?: string } }).cause?.code === "23P01") throw new UserFacingError("That time is now taken by another booking.");
    throw error;
  }
}

/**
 * Deletes an appointment for good (RLS: people who can see it). Take its Google / Outlook event away first
 * (pushAppointment with `removing`), since the row it's found by goes. False when there was none to delete.
 */
/** An appointment's status, or null when the person can't see it (RLS). */
export async function appointmentStatus(tx: UserTx, subAccountId: string, appointmentId: string): Promise<string | null> {
  const [row] = await tx
    .select({ status: appointments.status })
    .from(appointments)
    .where(and(eq(appointments.subAccountId, subAccountId), eq(appointments.id, appointmentId)));
  return row?.status ?? null;
}

export async function deleteAppointment(tx: UserTx, subAccountId: string, appointmentId: string): Promise<boolean> {
  const rows = await tx
    .delete(appointments)
    .where(and(eq(appointments.subAccountId, subAccountId), eq(appointments.id, appointmentId)))
    .returning({ id: appointments.id });
  return rows.length > 0;
}

// ── Public booking ──────────────────────────────────────────────────────────────────

export type PublicCalendar = AvailabilitySettings & {
  id: string;
  /**
   * "round_robin": shared out among `members`; "collective": all `members` attend (opaque ids and hours; on round robin
   * with "Visitors pick who they meet" also each member's `name`, so the visitor can choose).
   */
  kind: "single" | "round_robin" | "collective";
  members: { id: string; weeklyHours: WeeklyHours; name?: string }[];
  /** Extra questions on the booking form. */
  bookingQuestions: BookingQuestion[];
  /** Group bookings: people who can book the same time (1 = one booking per time). */
  seatsPerSlot: number;
  subAccountId: string;
  name: string;
  description: string | null;
  location: string | null;
  confirmationMessage: string | null;
  /** Free bookings: where the visitor goes once booked (null = show the confirmation). */
  redirectUrl: string | null;
  status: string;
  businessName: string;
  branding: { primaryColor?: string; logoUrl?: string };
  /** Lengths to choose from: other lengths visitors can pick besides durationMinutes ([] = only that one). */
  durationOptions: number[];
  /** The person shown on the booking page (null = none set). */
  hostName: string | null;
  hostPhotoUrl: string | null;
};

/** For visitors (withAnon). */
export async function getPublicCalendar(tx: UserTx, calendarId: string): Promise<PublicCalendar | null> {
  if (!/^[0-9a-f-]{36}$/i.test(calendarId)) return null;
  // Most bookings a day: the dates that already have them (one round trip with the calendar).
  const rows = await tx.execute<Record<string, unknown>>(sql`select g.*, app.calendar_full_days(g.id) as full_days from app.get_public_calendar(${calendarId}) g`);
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
    bufferBeforeMinutes: r.buffer_before_minutes == null ? null : Number(r.buffer_before_minutes),
    minNoticeMinutes: r.min_notice_minutes as number,
    maxDaysAhead: r.max_days_ahead as number,
    timezone: r.timezone as string,
    weeklyHours: (r.weekly_hours as AvailabilitySettings["weeklyHours"]) ?? {},
    blockedDates: (r.blocked_dates as string[]) ?? [],
    dateHours: (r.date_hours as DateHours | null) ?? {},
    fullDays: (r.full_days as string[] | null) ?? [],
    bookingQuestions: Array.isArray(r.booking_questions) ? (r.booking_questions as BookingQuestion[]) : [],
    seatsPerSlot: Math.max(1, Number(r.seats_per_slot ?? 1) || 1),
    location: r.location as string | null,
    confirmationMessage: r.confirmation_message as string | null,
    redirectUrl: (r.redirect_url as string | null) ?? null,
    status: r.status as string,
    businessName: r.business_name as string,
    branding: (r.branding as PublicCalendar["branding"]) ?? {},
    durationOptions: Array.isArray(r.duration_options) ? (r.duration_options as number[]).filter((m) => Number.isInteger(m) && m !== r.duration_minutes) : [],
    hostName: (r.host_name as string | null) ?? null,
    hostPhotoUrl: (r.host_photo_url as string | null) ?? null,
    lookBusyPercent: Math.min(50, Math.max(0, Number(r.look_busy_percent ?? 0) || 0)),
    kind: r.kind === "round_robin" || r.kind === "collective" ? r.kind : "single",
    members: Array.isArray(r.members)
      ? (r.members as { id: string; weeklyHours: WeeklyHours | null; name?: unknown }[]).map((m) => ({
          id: m.id,
          weeklyHours: m.weeklyHours ?? {},
          ...(typeof m.name === "string" && m.name ? { name: m.name } : {}),
        }))
      : [],
  };
}

/** Each team member's busy times (their booked appointments on any calendar), by member id. */
export async function getTeamBusy(tx: UserTx, calendarId: string, from: Date, to: Date): Promise<Map<string, Busy[]>> {
  const rows = await tx.execute<{ member_id: string; starts_at: string | Date; ends_at: string | Date }>(
    sql`select * from app.calendar_team_busy(${calendarId}, ${from.toISOString()}::timestamptz, ${to.toISOString()}::timestamptz)`,
  );
  const out = new Map<string, Busy[]>();
  for (const r of rows) out.set(r.member_id, [...(out.get(r.member_id) ?? []), { start: new Date(r.starts_at), end: new Date(r.ends_at) }]);
  return out;
}

/** Round robin with "Visitors pick who they meet": the team the visitor chooses from (empty when it's off). */
export function pickableHosts(cal: Pick<PublicCalendar, "kind" | "members">): { id: string; name: string }[] {
  return cal.kind === "round_robin" ? cal.members.flatMap((m) => (m.name ? [{ id: m.id, name: m.name }] : [])) : [];
}

/** The team of a round-robin calendar with each member's busy times. */
export function teamMembers(cal: Pick<PublicCalendar, "members">, busy: Map<string, Busy[]>): TeamMember[] {
  return cal.members.map((m) => ({ id: m.id, weeklyHours: m.weeklyHours, busy: busy.get(m.id) ?? [] }));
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
  phone: z.string().trim().max(40).refine((v) => v === "" || v.replace(/\D/g, "").length >= 7, "Enter a valid phone number").transform(storedPhone),
  notes: z.string().trim().max(2000),
  /** Answers to the calendar's booking questions, by question id. */
  answers: z.record(z.string().max(20), z.string().max(4000)).default({}),
  /** Lengths to choose from: the length the visitor picked (left out = the calendar's length). */
  durationMinutes: z.coerce.number().int().min(5).max(480).optional(),
  /** Round robin with "Visitors pick who they meet": the team member they chose (left out = anyone available). */
  hostId: z.uuid().optional(),
});

/** Books a slot for a visitor (withAnon). Re-checks the slot against opening hours and bookings. */
/** `extraBusy` blocks everyone (connected calendars); `memberBusy` blocks one team member (their own calendar). */
export async function bookAppointment(tx: UserTx, calendarId: string, input: z.input<typeof bookingInput>, extraBusy: Busy[] = [], memberBusy: Map<string, Busy[]> = new Map()) {
  const data = bookingInput.parse(input);
  const found = await getPublicCalendar(tx, calendarId);
  if (!found || found.status !== "active") throw new UserFacingError("This calendar isn't taking bookings right now.");
  const length = data.durationMinutes ?? found.durationMinutes;
  if (!bookingLengths(found).includes(length)) throw new UserFacingError("Pick one of the lengths on offer.");
  // The slot checks below use the length they picked.
  const cal = withLength(found, length);
  const answers = checkBookingAnswers(cal.bookingQuestions, data.answers);
  const start = new Date(data.startsAt);
  const from = new Date(start.getTime() - 86_400_000);
  const to = new Date(start.getTime() + 86_400_000);
  // Team calendar: the members free at this time; the database picks one of them.
  let freeMembers: string[] | null = null;
  if (cal.kind === "round_robin") {
    const booked = await getTeamBusy(tx, calendarId, from, to);
    for (const [id, list] of memberBusy) booked.set(id, [...(booked.get(id) ?? []), ...list]);
    freeMembers = membersFreeAt(cal, teamMembers(cal, booked), extraBusy, start);
    if (data.hostId) {
      const host = pickableHosts(cal).find((m) => m.id === data.hostId);
      if (!host) throw new UserFacingError("Pick someone from the list, or anyone available.");
      freeMembers = freeMembers.filter((id) => id === host.id);
      if (!freeMembers.length) throw new UserFacingError(`${host.name} isn't free at that time any more. Please pick another.`);
    }
    if (!freeMembers.length) throw new UserFacingError("That time isn't available any more. Please pick another.");
  } else if (cal.kind === "collective") {
    // Everyone attends: the calendar's own bookings and each member's (their own calendars too) must leave it free.
    const booked = await getTeamBusy(tx, calendarId, from, to);
    for (const [id, list] of memberBusy) booked.set(id, [...(booked.get(id) ?? []), ...list]);
    const busy = await getBusyTimes(tx, calendarId, from, to);
    if (!everyoneFreeAt(cal, teamMembers(cal, booked), [...busy, ...extraBusy], start)) throw new UserFacingError("That time isn't available any more. Please pick another.");
  } else {
    const busy = await getBusyTimes(tx, calendarId, from, to);
    if (!isSlotOpen({ ...cal, taken: countSeats(cal, busy) }, [...busy, ...extraBusy], start)) throw new UserFacingError("That time isn't available any more. Please pick another.");
  }
  const [first, ...rest] = data.name.split(/\s+/);
  const contact = JSON.stringify({ first_name: first, last_name: rest.join(" "), email: data.email, phone: data.phone, answers, ...(length !== found.durationMinutes ? { durationMinutes: length } : {}) });
  let appointmentId: string;
  try {
    const [row] = await tx.execute<{ id: string }>(
      freeMembers
        ? sql`select app.book_team_appointment(${calendarId}, ${start.toISOString()}::timestamptz, ${contact}::jsonb, ${data.notes}, ${pgUuidArray(freeMembers)}) as id`
        : cal.kind === "collective"
          ? sql`select app.book_collective_appointment(${calendarId}, ${start.toISOString()}::timestamptz, ${contact}::jsonb, ${data.notes}) as id`
          : sql`select app.book_appointment(${calendarId}, ${start.toISOString()}::timestamptz, ${contact}::jsonb, ${data.notes}) as id`,
    );
    appointmentId = row!.id;
  } catch (error) {
    const code = (error as { cause?: { code?: string } }).cause?.code;
    if (code === "23P01") throw new UserFacingError("Someone just booked that time. Please pick another.");
    if (code === "22023") throw new UserFacingError("That time can't be booked. Please pick another.");
    if (code === "P0003") throw new UserFacingError("We can't take this booking online. Please contact us directly.");
    if (code === "P0004") throw new UserFacingError("Online payment for this calendar isn't working right now. Please contact us directly.");
    if (code === "P0005") throw new UserFacingError("Enter your email address: it's needed for the payment.");
    if (code === "P0006") throw new UserFacingError("You've already booked this time.");
    if (code === DAY_FULL) throw new UserFacingError(DAY_FULL_MESSAGE);
    throw error;
  }
  return { calendar: found, start, appointmentId, durationMinutes: length };
}

/** Most bookings a day: the database refuses a visitor's booking or move into a full day with this code. */
export const DAY_FULL = "P0007";
export const DAY_FULL_MESSAGE = "That day is fully booked. Please pick another day.";

const pgUuidArray = (ids: string[]) => sql`array[${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)}]::uuid[]`;
export { pgUuidArray };

// ── Round-robin team ────────────────────────────────────────────────────────────────────

export const calendarTeamInput = z.object({
  /** "collective": everyone on the team attends each booking (a time is open when all are free). */
  kind: z.enum(["single", "round_robin", "collective"]),
  /** One-person calendar: whose calendar it is (their own Google calendar and Meet links are used). */
  ownerUserId: z.uuid().nullable().optional(),
  distribution: z.enum(["availability", "equal"]).default("availability"),
  /** Round robin: whether the booked member becomes the lead's owner (docs/CALENDARS.md "Assigning the lead"). */
  assignLead: z.enum(["always", "if_unowned", "off"]).default("if_unowned"),
  /** The pipeline whose open deal the booked member gets (null: the contact's open deals on any pipeline). */
  leadPipelineId: z.uuid().nullable().default(null),
  /** Round robin: the booking page lists the team by name and the visitor picks one (left out = keep as it is). */
  visitorPicksHost: z.boolean().optional(),
  members: z
    .array(
      z.object({
        userId: z.uuid(),
        priority: z.coerce.number().int().min(1).max(3).default(2),
        weeklyHours: weeklyHoursSchema.nullable().default(null),
      }),
    )
    .max(50),
}).superRefine((v, ctx) => {
  if (v.kind === "round_robin" && v.members.length === 0) ctx.addIssue({ code: "custom", message: "Add at least one team member for round robin" });
  if (v.kind === "collective" && v.members.length < 2) ctx.addIssue({ code: "custom", message: "Add at least two team members for a collective calendar" });
  if (new Set(v.members.map((m) => m.userId)).size !== v.members.length) ctx.addIssue({ code: "custom", message: "Each person can be added once" });
});

type Person = { userId: string; name: string | null; email: string | null };
/** One row per person, by name. */
function peopleByName(rows: Person[]) {
  const seen = new Map<string, { userId: string; name: string; email: string }>();
  for (const p of rows) if (!seen.has(p.userId)) seen.set(p.userId, { userId: p.userId, name: p.name || p.email || "Team member", email: p.email ?? "" });
  return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name));
}

const clientTeam = (tx: UserTx, subAccountId: string): Promise<Person[]> =>
  tx
    .select({ userId: subAccountMembers.userId, name: profiles.fullName, email: profiles.email })
    .from(subAccountMembers)
    .innerJoin(profiles, eq(profiles.id, subAccountMembers.userId))
    .where(eq(subAccountMembers.subAccountId, subAccountId));

/**
 * Everyone who works in a client account: the client team and the whole agency team. For assigning conversations,
 * mentions, form notifications and WhatsApp numbers; calendars use `listHostCandidates`.
 */
export async function listAccountTeam(tx: UserTx, subAccountId: string) {
  const client = await clientTeam(tx, subAccountId);
  const agency = await tx
    .select({ userId: agencyMembers.userId, name: profiles.fullName, email: profiles.email })
    .from(agencyMembers)
    .innerJoin(subAccounts, eq(subAccounts.agencyId, agencyMembers.agencyId))
    .innerJoin(profiles, eq(profiles.id, agencyMembers.userId))
    .where(eq(subAccounts.id, subAccountId))
    .catch(() => []);
  return peopleByName([...client, ...agency]);
}

/**
 * People who can host bookings on a client's calendars: the client's own team, plus anyone already on one of its
 * calendars or appointments (often someone from the agency), so those keep their host. The rest of the agency's team
 * isn't listed (docs/CALENDARS.md "Who can host").
 */
export async function listHostCandidates(tx: UserTx, subAccountId: string) {
  const client = await clientTeam(tx, subAccountId);
  const known = new Set(client.map((p) => p.userId));
  const extra = new Set<string>();
  const add = (rows: { userId: string | null }[]) => {
    for (const { userId } of rows) if (userId && !known.has(userId)) extra.add(userId);
  };
  add(await tx.selectDistinct({ userId: calendars.ownerUserId }).from(calendars).where(eq(calendars.subAccountId, subAccountId)));
  add(await tx.selectDistinct({ userId: calendarMembers.userId }).from(calendarMembers).where(eq(calendarMembers.subAccountId, subAccountId)));
  // Only appointments of people not found yet, so a busy account's bookings aren't all read.
  const found = [...known, ...extra];
  add(
    await tx
      .selectDistinct({ userId: appointments.assignedUserId })
      .from(appointments)
      .where(and(eq(appointments.subAccountId, subAccountId), isNotNull(appointments.assignedUserId), found.length ? notInArray(appointments.assignedUserId, found) : undefined)),
  );
  if (!extra.size) return peopleByName(client);
  const profile = new Map((await tx.select({ userId: profiles.id, name: profiles.fullName, email: profiles.email }).from(profiles).where(inArray(profiles.id, [...extra]))).map((p) => [p.userId, p]));
  // Someone who has left both teams may have no profile the viewer can read; they stay listed as "Team member".
  return peopleByName([...client, ...[...extra].map((userId) => profile.get(userId) ?? { userId, name: null, email: null })]);
}

export async function listCalendarMembers(tx: UserTx, calendarId: string) {
  return tx
    .select({ id: calendarMembers.id, userId: calendarMembers.userId, priority: calendarMembers.priority, weeklyHours: calendarMembers.weeklyHours, name: profiles.fullName, email: profiles.email })
    .from(calendarMembers)
    .innerJoin(profiles, eq(profiles.id, calendarMembers.userId))
    .where(eq(calendarMembers.calendarId, calendarId))
    .orderBy(asc(calendarMembers.priority), asc(calendarMembers.createdAt));
}

const TEAM_ONLY = "Team members must be on this client's team.";

/** Saves a calendar's type, how bookings are shared out, and its team (replacing the old team). */
export async function saveCalendarTeam(tx: UserTx, scope: { agencyId: string; subAccountId: string }, calendarId: string, input: z.input<typeof calendarTeamInput>) {
  const d = calendarTeamInput.parse(input);
  try {
    // Read before anything is saved, so people already on this calendar still count.
    const allowed = new Set(d.ownerUserId || d.members.length ? (await listHostCandidates(tx, scope.subAccountId)).map((c) => c.userId) : []);
    if (d.ownerUserId && !allowed.has(d.ownerUserId)) throw new UserFacingError("The host must be on this client's team.");
    const rows = await tx
      .update(calendars)
      .set({
        kind: d.kind,
        distribution: d.distribution,
        assignLead: d.assignLead,
        leadPipelineId: d.leadPipelineId,
        ...(d.visitorPicksHost !== undefined ? { visitorPicksHost: d.visitorPicksHost && d.kind === "round_robin" } : {}),
        ...(d.ownerUserId !== undefined ? { ownerUserId: d.ownerUserId } : {}),
      })
      .where(and(eq(calendars.subAccountId, scope.subAccountId), eq(calendars.id, calendarId)))
      .returning({ id: calendars.id });
    if (!rows.length) throw new UserFacingError("Only admins can change calendar settings.");
    if (d.members.some((m) => !allowed.has(m.userId))) throw new UserFacingError(TEAM_ONLY);
    const keep = d.members.map((m) => m.userId);
    await tx
      .delete(calendarMembers)
      .where(and(eq(calendarMembers.calendarId, calendarId), keep.length ? notInArray(calendarMembers.userId, keep) : undefined));
    for (const m of d.members) {
      await tx
        .insert(calendarMembers)
        .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, calendarId, userId: m.userId, priority: m.priority, weeklyHours: m.weeklyHours })
        .onConflictDoUpdate({ target: [calendarMembers.calendarId, calendarMembers.userId], set: { priority: m.priority, weeklyHours: m.weeklyHours } });
    }
  } catch (error) {
    if (error instanceof UserFacingError) throw error;
    if (isSeatsCheck(error)) throw new UserFacingError(SEATS_ROUND_ROBIN);
    if (isLeadPipelineMissing(error)) throw new UserFacingError("Choose one of this client's pipelines.");
    if (isPermissionDenied(error)) throw new UserFacingError(TEAM_ONLY);
    throw error;
  }
}

/** Whether the signed-in person can see this booking (row-level security decides). */
export async function canSeeAppointment(tx: UserTx, subAccountId: string, appointmentId: string) {
  if (!/^[0-9a-f-]{36}$/i.test(appointmentId)) return false;
  const [row] = await tx.select({ id: appointments.id }).from(appointments).where(and(eq(appointments.subAccountId, subAccountId), eq(appointments.id, appointmentId)));
  return !!row;
}
