import { appointments, calendarMembers, calendars, contactNotes, contacts, profiles, type UserTx } from "@asr/db";
import { and, asc, desc, eq, gte, inArray, lt, or, sql, type SQL } from "drizzle-orm";
import { appointmentHost } from "./appointment-host";
import { APPOINTMENT_STATUS_LABELS, type AnyAppointmentStatus, type ListSort } from "./appointment-view";
import { UserFacingError } from "./errors";

/**
 * The Calendars page's Calendar view and Appointment list (docs/CALENDARS.md "Calendar view and appointment
 * list"). Read as the signed-in person, so row-level security decides which appointments they see: someone whose
 * data scope is "assigned" only gets their own bookings and those of contacts they can see.
 */
export type AppointmentSearch = {
  from?: Date;
  to?: Date;
  calendarIds?: string[];
  /** A person's id, "none" for no one assigned, or empty for anyone. */
  user?: string;
  statuses?: AnyAppointmentStatus[];
  /** Contact name, email or phone. */
  q?: string;
  sort?: ListSort;
  dir?: "asc" | "desc";
  limit?: number;
  offset?: number;
};

const hostId = appointmentHost("appointments", "calendars");
const escapeLike = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);
const contactName = sql<string | null>`nullif(trim(concat_ws(' ', ${contacts.firstName}, ${contacts.lastName})), '')`;

/** One page of appointments and how many match in all (one statement). */
export async function searchAppointments(tx: UserTx, subAccountId: string, s: AppointmentSearch) {
  const where: (SQL | undefined)[] = [eq(appointments.subAccountId, subAccountId)];
  if (s.from) where.push(gte(appointments.startsAt, s.from));
  if (s.to) where.push(lt(appointments.startsAt, s.to));
  if (s.calendarIds?.length) where.push(inArray(appointments.calendarId, s.calendarIds));
  if (s.user === "none") where.push(sql`${hostId} is null`);
  else if (s.user) where.push(sql`${hostId} = ${s.user}::uuid`);
  const statuses = (s.statuses ?? []).filter((x) => x in APPOINTMENT_STATUS_LABELS);
  if (statuses.length) where.push(inArray(appointments.status, statuses));
  const q = s.q?.trim();
  if (q) {
    const like = `%${escapeLike(q)}%`;
    const digits = q.replace(/\D/g, "");
    where.push(
      or(
        sql`${contactName} ilike ${like}`,
        sql`${contacts.email} ilike ${like}`,
        digits.length >= 4 ? sql`regexp_replace(coalesce(${contacts.phone}, ''), '\\D', '', 'g') like ${`%${digits}%`}` : undefined,
      ),
    );
  }
  const dir = s.dir === "desc" ? desc : asc;
  const order = {
    start: [dir(appointments.startsAt)],
    created: [dir(appointments.createdAt)],
    contact: [sql`${contactName} ${sql.raw(s.dir === "desc" ? "desc" : "asc")} nulls last`, asc(appointments.startsAt)],
    calendar: [dir(calendars.name), asc(appointments.startsAt)],
    status: [dir(appointments.status), asc(appointments.startsAt)],
  }[s.sort ?? "start"];

  const rows = await tx
    .select({
      id: appointments.id,
      startsAt: appointments.startsAt,
      endsAt: appointments.endsAt,
      status: appointments.status,
      notes: appointments.notes,
      cancelReason: appointments.cancelReason,
      answers: appointments.answers,
      source: appointments.source,
      createdAt: appointments.createdAt,
      rescheduledAt: appointments.rescheduledAt,
      calendarId: appointments.calendarId,
      calendarName: calendars.name,
      calendarKind: calendars.kind,
      timezone: calendars.timezone,
      location: calendars.location,
      contactId: appointments.contactId,
      contactName,
      contactEmail: contacts.email,
      contactPhone: contacts.phone,
      /** Who it's with: the person assigned, or the calendar's host. */
      assignedUserId: hostId,
      assignedName: sql<string | null>`(select coalesce(nullif(p.full_name, ''), p.email) from ${profiles} p where p.id = ${hostId})`,
      meetingUrl: appointments.meetingUrl,
      meetingProvider: appointments.meetingProvider,
      meetingHostUserId: appointments.meetingHostUserId,
      total: sql<number>`(count(*) over ())::int`,
    })
    .from(appointments)
    .innerJoin(calendars, eq(calendars.id, appointments.calendarId))
    .leftJoin(contacts, eq(contacts.id, appointments.contactId))
    .where(and(...where))
    .orderBy(...order, asc(appointments.id))
    .limit(Math.min(Math.max(s.limit ?? 50, 1), 2000))
    .offset(Math.max(s.offset ?? 0, 0));
  const total = rows[0]?.total ?? 0;
  return {
    total,
    rows: rows.map(({ total: _, meetingUrl, ...r }) => ({ ...r, meetingUrl: meetingUrl?.startsWith("https://") ? meetingUrl : null })),
  };
}
export type AppointmentSearchRow = Awaited<ReturnType<typeof searchAppointments>>["rows"][number];

/** CSV export of the list: a header row, then one row per appointment, times in `tz`. */
export function appointmentsCsvRows(rows: AppointmentSearchRow[], tz: string) {
  const date = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" });
  const time = new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const stamp = (d: Date) => `${date.format(d)} ${time.format(d)}`;
  return [
    ["Date", "Start", "End", "Time zone", "Contact", "Email", "Phone", "Calendar", "Assigned to", "Status", "Meeting link", "Source", "Notes", "Cancel reason", "Created"],
    ...rows.map((r) => [
      date.format(r.startsAt),
      time.format(r.startsAt),
      time.format(r.endsAt),
      tz,
      r.contactName ?? "",
      r.contactEmail ?? "",
      r.contactPhone ?? "",
      r.calendarName,
      r.assignedName ?? "",
      APPOINTMENT_STATUS_LABELS[r.status as AnyAppointmentStatus] ?? r.status,
      r.meetingUrl ?? "",
      r.source,
      r.notes ?? "",
      r.cancelReason ?? "",
      stamp(r.createdAt),
    ]),
  ];
}

/**
 * The team moves a booking to another time (same length). Unlike the visitor's reschedule link it isn't held
 * to the booking hours or notice period, but the database still refuses a time that clashes with another
 * booking on the calendar (or a full group time). Reminders go out again for the new time.
 */
export async function rescheduleAppointment(tx: UserTx, scope: { subAccountId: string; userId: string }, appointmentId: string, startsAt: Date) {
  if (Number.isNaN(startsAt.getTime())) throw new UserFacingError("Pick a date and time.");
  const [a] = await tx
    .select({
      agencyId: appointments.agencyId,
      startsAt: appointments.startsAt,
      endsAt: appointments.endsAt,
      status: appointments.status,
      contactId: appointments.contactId,
      calendarName: calendars.name,
      timezone: calendars.timezone,
    })
    .from(appointments)
    .innerJoin(calendars, eq(calendars.id, appointments.calendarId))
    .where(and(eq(appointments.subAccountId, scope.subAccountId), eq(appointments.id, appointmentId)));
  if (!a) throw new UserFacingError("Appointment not found.");
  if (a.status !== "booked") throw new UserFacingError("Only booked appointments can be moved.");
  if (a.startsAt.getTime() === startsAt.getTime()) return { moved: false };
  const endsAt = new Date(startsAt.getTime() + (a.endsAt.getTime() - a.startsAt.getTime()));
  try {
    const done = await tx
      .update(appointments)
      .set({ startsAt, endsAt, rescheduledAt: new Date(), remindersSent: [] })
      .where(and(eq(appointments.subAccountId, scope.subAccountId), eq(appointments.id, appointmentId), eq(appointments.status, "booked")))
      .returning({ id: appointments.id });
    if (!done.length) throw new UserFacingError("You can't move this appointment.");
  } catch (error) {
    if ((error as { cause?: { code?: string } }).cause?.code === "23P01") throw new UserFacingError("That time clashes with another booking on this calendar.");
    throw error;
  }
  if (a.contactId) {
    const fmt = (d: Date) =>
      new Intl.DateTimeFormat("en-IN", { timeZone: a.timezone, weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" }).format(d);
    // The note is a courtesy: someone without access to the contact's notes still moves the booking.
    await tx
      .transaction((sp) =>
        sp.insert(contactNotes).values({
          agencyId: a.agencyId,
          subAccountId: scope.subAccountId,
          contactId: a.contactId!,
          authorUserId: scope.userId,
          body: `Moved "${a.calendarName}" from ${fmt(a.startsAt)} to ${fmt(startsAt)} (${a.timezone}).`,
        }),
      )
      .catch(() => undefined);
  }
  return { moved: true };
}

/**
 * The team changes who a round robin booking is with (docs/CALENDARS.md "Changing who it's with"): any member of the
 * calendar's team, at the same time. The database refuses it when that person already has a booking on this calendar
 * then. Read and written as the signed-in person (row-level security). The caller then moves the Google / Outlook event
 * and the Zoom meeting to the new person (`pushAppointment` with `rehost`).
 */
export async function reassignAppointment(tx: UserTx, scope: { subAccountId: string; userId: string }, appointmentId: string, hostUserId: string) {
  const [a] = await tx
    .select({
      agencyId: appointments.agencyId,
      status: appointments.status,
      startsAt: appointments.startsAt,
      contactId: appointments.contactId,
      calendarId: appointments.calendarId,
      assignedUserId: appointments.assignedUserId,
      meetingUrl: appointments.meetingUrl,
      calendarName: calendars.name,
      kind: calendars.kind,
      timezone: calendars.timezone,
    })
    .from(appointments)
    .innerJoin(calendars, eq(calendars.id, appointments.calendarId))
    .where(and(eq(appointments.subAccountId, scope.subAccountId), eq(appointments.id, appointmentId)));
  if (!a) throw new UserFacingError("Appointment not found.");
  if (a.kind !== "round_robin") throw new UserFacingError("Only bookings on a round robin calendar can change who they're with.");
  if (a.status !== "booked") throw new UserFacingError("Only booked appointments can change who they're with.");
  if (a.assignedUserId === hostUserId) return { changed: false, meetingUrl: a.meetingUrl };
  const [member] = await tx
    .select({ userId: calendarMembers.userId, name: sql<string>`coalesce(nullif(${profiles.fullName}, ''), ${profiles.email}, 'a team member')` })
    .from(calendarMembers)
    .innerJoin(profiles, eq(profiles.id, calendarMembers.userId))
    .where(and(eq(calendarMembers.calendarId, a.calendarId), eq(calendarMembers.userId, hostUserId)));
  if (!member) throw new UserFacingError("That person isn't on this calendar's team.");
  try {
    const done = await tx
      .update(appointments)
      .set({ assignedUserId: member.userId })
      .where(and(eq(appointments.subAccountId, scope.subAccountId), eq(appointments.id, appointmentId), eq(appointments.status, "booked")))
      .returning({ id: appointments.id });
    if (!done.length) throw new UserFacingError("You can't change this appointment.");
  } catch (error) {
    if ((error as { cause?: { code?: string } }).cause?.code === "23P01") throw new UserFacingError(`${member.name} already has a booking on this calendar at that time.`);
    throw error;
  }
  if (a.contactId) {
    const when = new Intl.DateTimeFormat("en-IN", { timeZone: a.timezone, weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" }).format(a.startsAt);
    // The note is a courtesy: someone without access to the contact's notes still makes the change.
    await tx
      .transaction((sp) =>
        sp.insert(contactNotes).values({
          agencyId: a.agencyId,
          subAccountId: scope.subAccountId,
          contactId: a.contactId!,
          authorUserId: scope.userId,
          body: `"${a.calendarName}" on ${when} (${a.timezone}) is now with ${member.name}.`,
        }),
      )
      .catch(() => undefined);
  }
  return { changed: true, meetingUrl: a.meetingUrl };
}

/** A booking's meeting link as the signed-in person sees it (null when it has none). */
export async function appointmentMeetingUrl(tx: UserTx, subAccountId: string, appointmentId: string): Promise<string | null> {
  const [a] = await tx
    .select({ meetingUrl: appointments.meetingUrl })
    .from(appointments)
    .where(and(eq(appointments.subAccountId, subAccountId), eq(appointments.id, appointmentId)));
  return a?.meetingUrl ?? null;
}
