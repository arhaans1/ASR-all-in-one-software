import { appointments, calendarMembers, calendars, contactNotes, contacts, type UserTx } from "@asr/db";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { UserFacingError } from "./errors";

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
});

export async function bookAppointmentForContact(tx: UserTx, scope: { subAccountId: string; userId: string }, input: z.input<typeof teamBookingInput>) {
  const d = teamBookingInput.parse(input);
  if (Number.isNaN(d.startsAt.getTime())) throw new UserFacingError("Pick a date and time.");
  if (d.startsAt.getTime() < Date.now() - 86_400_000) throw new UserFacingError("Pick a time from today on.");
  const [cal] = await tx
    .select({ id: calendars.id, agencyId: calendars.agencyId, name: calendars.name, kind: calendars.kind, durationMinutes: calendars.durationMinutes, timezone: calendars.timezone })
    .from(calendars)
    .where(and(eq(calendars.subAccountId, scope.subAccountId), eq(calendars.id, d.calendarId)));
  if (!cal) throw new UserFacingError("Calendar not found.");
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

  const endsAt = new Date(d.startsAt.getTime() + cal.durationMinutes * 60_000);
  let id: string;
  try {
    const [row] = await tx
      .insert(appointments)
      .values({
        agencyId: cal.agencyId,
        subAccountId: scope.subAccountId,
        calendarId: cal.id,
        contactId: contact.id,
        startsAt: d.startsAt,
        endsAt,
        status: "booked",
        notes: d.notes || null,
        source: "team",
        assignedUserId,
        remindersSent: d.sendConfirmation ? [] : ["confirmation"],
      })
      .returning({ id: appointments.id });
    id = row!.id;
  } catch (error) {
    if ((error as { cause?: { code?: string } }).cause?.code === "23P01") {
      throw new UserFacingError(cal.kind === "round_robin" ? "That time clashes with another of their bookings on this calendar." : "That time clashes with another booking on this calendar.");
    }
    throw error;
  }

  const when = new Intl.DateTimeFormat("en-IN", { timeZone: cal.timezone, weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" }).format(d.startsAt);
  // The note is a courtesy: someone without access to the contact's notes still books.
  await tx
    .transaction((sp) =>
      sp.insert(contactNotes).values({
        agencyId: cal.agencyId,
        subAccountId: scope.subAccountId,
        contactId: contact.id,
        authorUserId: scope.userId,
        body: `Booked "${cal.name}" for ${when} (${cal.timezone}) by the team.${d.notes ? `\n\n${d.notes}` : ""}`,
      }),
    )
    .catch(() => undefined);
  return { appointmentId: id, calendarName: cal.name };
}

/** The calendars the team can book on (any status: pausing only closes the booking page), with their kind. */
export async function teamBookingCalendars(tx: UserTx, subAccountId: string) {
  return tx
    .select({ id: calendars.id, name: calendars.name, kind: calendars.kind, durationMinutes: calendars.durationMinutes, status: calendars.status })
    .from(calendars)
    .where(eq(calendars.subAccountId, subAccountId))
    .orderBy(calendars.name);
}
