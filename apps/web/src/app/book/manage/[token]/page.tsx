import { getManagedAppointment, leaveOut, openOwnDay, withLength } from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache } from "react";
import { loadBookingCalendar } from "@/lib/page-forms";
import { ManageBooking } from "./manage-booking";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: { absolute: "Your booking" }, robots: { index: false } };

const load = cache((token: string) => withService(getDatabase(), (tx) => getManagedAppointment(tx, token)));

/** The visitor's own page for one booking (linked from their confirmation and reminders). */
export default async function ManageBookingPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const appt = await load(token);
  if (!appt) notFound();
  let calendar = null;
  if (appt.canReschedule) {
    const loaded = await loadBookingCalendar(appt.calendarId);
    // Most bookings a day: the booking still counts on its own day, so that day stays open for the move.
    // The booking keeps its own length (the visitor may have picked one of the calendar's lengths).
    const cal = loaded ? withLength(openOwnDay(loaded, appt.startsAt), Math.round((appt.endsAt.getTime() - appt.startsAt.getTime()) / 60_000)) : null;
    // Leave the booking's own time out of the busy list so the times around it stay open.
    const own = [appt.startsAt.toISOString(), appt.endsAt.toISOString()].join("|");
    const notOwn = (list: [string, string][]) => list.filter(([s, e]) => `${new Date(s).toISOString()}|${new Date(e).toISOString()}` !== own);
    if (cal?.team.length) calendar = { ...cal, busy: notOwn(cal.busy), team: cal.team.map((m) => ({ ...m, busy: notOwn(m.busy) })) };
    else if (cal) {
      // On a group time with others booked, one seat is given back instead.
      const left = leaveOut(cal, cal.busy.map(([s, e]) => ({ start: new Date(s), end: new Date(e) })), { start: appt.startsAt, end: appt.endsAt });
      calendar = { ...left.cal, busy: left.busy.map((b) => [b.start.toISOString(), b.end.toISOString()] as [string, string]) };
    }
  }
  const color = appt.branding.primaryColor && /^#[0-9a-f]{6}$/i.test(appt.branding.primaryColor) ? appt.branding.primaryColor : "#4f46e5";
  return (
    <main data-light-page="" className="min-h-screen bg-[#f6f6f8] px-4 py-10 text-[#0b0b10] sm:py-16">
      <div className="mx-auto w-full max-w-xl rounded-3xl bg-white p-6 shadow-sm ring-1 ring-black/5 sm:p-8">
        <p className="text-sm text-black/50">{appt.businessName}</p>
        <h1 className="mt-1 text-2xl font-bold tracking-tight">Your booking</h1>
        <ManageBooking
          token={token}
          color={color}
          calendar={calendar}
          appt={{
            calendarName: appt.calendarName,
            firstName: appt.firstName,
            startsAt: appt.startsAt.toISOString(),
            timezone: appt.timezone,
            location: appt.location,
            meetingUrl: appt.meetingUrl,
            status: appt.status,
            past: appt.startsAt.getTime() <= Date.now(),
            canCancel: appt.canCancel,
            canReschedule: appt.canReschedule && !!calendar,
            locked: appt.locked,
          }}
        />
      </div>
    </main>
  );
}
