import { appointments, calendarMembers, calendars, contactNotes, contacts, type UserTx } from "@asr/db";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { addDays, ymdInZone, zonedTimeToUtc } from "./availability";
import { UserFacingError } from "./errors";

/** How often a repeat booking comes back (docs/CALENDARS.md "Repeat bookings"). */
export const REPEAT_EVERY = ["week", "2weeks", "4weeks", "month"] as const;
export type RepeatEvery = (typeof REPEAT_EVERY)[number];
export const REPEAT_LABELS: Record<RepeatEvery, string> = { week: "Every week", "2weeks": "Every 2 weeks", "4weeks": "Every 4 weeks", month: "Every month" };
export const REPEAT_TIMES_MAX = 12;

/**
 * The start times of a repeat booking: the same local time in `tz` every week, 2 weeks, 4 weeks or month (a 31st
 * falls on the month's last day), `times` in all, the first being `start`.
 */
export function repeatStarts(start: Date, tz: string, every: RepeatEvery, times: number): Date[] {
  const ymd = ymdInZone(start, tz);
  const hhmm = new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(start);
  const extra = start.getTime() - zonedTimeToUtc(ymd, hhmm, tz).getTime();
  const out: Date[] = [];
  for (let i = 0; i < times; i++) {
    let day: string;
    if (every === "month") {
      const [y, m, d] = ymd.split("-").map(Number) as [number, number, number];
      const first = new Date(Date.UTC(y, m - 1 + i, 1));
      const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
      day = `${first.getUTCFullYear()}-${String(first.getUTCMonth() + 1).padStart(2, "0")}-${String(Math.min(d, last)).padStart(2, "0")}`;
    } else {
      day = addDays(ymd, i * (every === "week" ? 7 : every === "2weeks" ? 14 : 28));
    }
    out.push(new Date(zonedTimeToUtc(day, hhmm, tz).getTime() + extra));
  }
  return out;
}

/**
 * The team books an appointment for a contact (docs/CALENDARS.md "Booking for a contact"). Like the team's
 * reschedule it isn't held to the booking hours, notice period or a paused calendar, and no payment is taken, but the
 * database still refuses a time that clashes with another booking (or a full group time). Read and written as the
 * signed-in person, so row-level security decides which calendars and contacts they can book. The confirmation
 * and reminders go out as for any booking (the jobs tick), unless `sendConfirmation` is off.
 */
export const teamBookingInput = z.object({
  calendarId: z.uuid({ message: "Pick a calendar." }),
  contactId: z.uuid({ message: "Pick a contact." }),
  startsAt: z.date(),
  /** Round robin: the team member it's with (one of the calendar's team). */
  hostUserId: z.uuid().nullable().default(null),
  notes: z.string().trim().max(2000).default(""),
  sendConfirmation: z.boolean().default(true),
  /** How long, in minutes (left out = the calendar's length). Not held to the lengths visitors can pick; group calendars keep their own. */
  durationMinutes: z.coerce.number().int("The length is whole minutes.").min(5, "The length is at least 5 minutes.").max(480, "The length is up to 480 minutes.").nullable().default(null),
  /** Book the same time again every week / 2 weeks / 4 weeks / month, `times` bookings in all (2 to 12). */
  repeat: z
    .object({ every: z.enum(REPEAT_EVERY), times: z.coerce.number().int().min(2, "Repeat it at least 2 times.").max(REPEAT_TIMES_MAX, `Repeat it at most ${REPEAT_TIMES_MAX} times.`) })
    .nullable()
    .default(null),
});

export async function bookAppointmentForContact(tx: UserTx, scope: { subAccountId: string; userId: string }, input: z.input<typeof teamBookingInput>) {
  const d = teamBookingInput.parse(input);
  if (Number.isNaN(d.startsAt.getTime())) throw new UserFacingError("Pick a date and time.");
  if (d.startsAt.getTime() < Date.now() - 86_400_000) throw new UserFacingError("Pick a time from today on.");
  const [cal] = await tx
    .select({ id: calendars.id, agencyId: calendars.agencyId, name: calendars.name, kind: calendars.kind, durationMinutes: calendars.durationMinutes, timezone: calendars.timezone, seatsPerSlot: calendars.seatsPerSlot })
    .from(calendars)
    .where(and(eq(calendars.subAccountId, scope.subAccountId), eq(calendars.id, d.calendarId)));
  if (!cal) throw new UserFacingError("Calendar not found.");
  const length = d.durationMinutes ?? cal.durationMinutes;
  // A group time is one shared session: every seat has the calendar's own length.
  if (cal.seatsPerSlot > 1 && length !== cal.durationMinutes) throw new UserFacingError(`Group bookings on this calendar are ${cal.durationMinutes} minutes.`);
  const [contact] = await tx.select({ id: contacts.id }).from(contacts).where(and(eq(contacts.subAccountId, scope.subAccountId), eq(contacts.id, d.contactId)));
  if (!contact) throw new UserFacingError("Contact not found.");

  let assignedUserId: string | null = null;
  if (cal.kind === "round_robin") {
    if (!d.hostUserId) throw new UserFacingError("Pick who it's with: this calendar shares bookings across a team.");
    const [member] = await tx
      .select({ userId: calendarMembers.userId })
      .from(calendarMembers)
      .where(and(eq(calendarMembers.calendarId, cal.id), eq(calendarMembers.userId, d.hostUserId)));
    if (!member) throw new UserFacingError("That person isn't on this calendar's team.");
    assignedUserId = member.userId;
  }

  const fmt = new Intl.DateTimeFormat("en-IN", { timeZone: cal.timezone, weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" });
  const starts = d.repeat ? repeatStarts(d.startsAt, cal.timezone, d.repeat.every, d.repeat.times) : [d.startsAt];
  const ids: string[] = [];
  // A repeat booking is all or nothing: if one of them clashes, the whole call (and its transaction) fails.
  for (const [i, startsAt] of starts.entries()) {
    try {
      const [row] = await tx
        .insert(appointments)
        .values({
          agencyId: cal.agencyId,
          subAccountId: scope.subAccountId,
          calendarId: cal.id,
          contactId: contact.id,
          startsAt,
          endsAt: new Date(startsAt.getTime() + length * 60_000),
          status: "booked",
          notes: d.notes || null,
          source: "team",
          assignedUserId,
          // A repeat booking sends one confirmation (for the first); each still gets its reminders.
          remindersSent: d.sendConfirmation && i === 0 ? [] : ["confirmation"],
        })
        .returning({ id: appointments.id });
      ids.push(row!.id);
    } catch (error) {
      if ((error as { cause?: { code?: string } }).cause?.code === "23P01") {
        const clash = cal.kind === "round_robin" ? "clashes with another of their bookings on this calendar" : "clashes with another booking on this calendar";
        throw new UserFacingError(starts.length > 1 ? `Booking ${i + 1} of ${starts.length} (${fmt.format(startsAt)}) ${clash}. Nothing was booked.` : `That time ${clash}.`);
      }
      throw error;
    }
  }

  const when = starts.length > 1
    ? `${starts.length} times (${REPEAT_LABELS[d.repeat!.every].toLowerCase()}): ${starts.map((s) => fmt.format(s)).join("; ")}`
    : `for ${fmt.format(d.startsAt)}`;
  // The note is a courtesy: someone without access to the contact's notes still books.
  await tx
    .transaction((sp) =>
      sp.insert(contactNotes).values({
        agencyId: cal.agencyId,
        subAccountId: scope.subAccountId,
        contactId: contact.id,
        authorUserId: scope.userId,
        body: `Booked "${cal.name}"${length !== cal.durationMinutes ? ` (${length} min)` : ""} ${when} (${cal.timezone}) by the team.${d.notes ? `\n\n${d.notes}` : ""}`,
      }),
    )
    .catch(() => undefined);
  return { appointmentId: ids[0]!, appointmentIds: ids, calendarName: cal.name };
}

/** The calendars the team can book on (any status: pausing only closes the booking page), with their kind. */
export async function teamBookingCalendars(tx: UserTx, subAccountId: string) {
  return tx
    .select({ id: calendars.id, name: calendars.name, kind: calendars.kind, durationMinutes: calendars.durationMinutes, seatsPerSlot: calendars.seatsPerSlot, status: calendars.status })
    .from(calendars)
    .where(eq(calendars.subAccountId, subAccountId))
    .orderBy(calendars.name);
}
