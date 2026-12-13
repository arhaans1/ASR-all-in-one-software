import { bookAppointment, bookingPrice, externalBusy, getManagedAppointment, manageToken, manageUrl, memberExternalBusy, pushAppointment, saveConversionTracking, setAppointmentOrigin } from "@asr/core";
import { getDatabase, withAnon, withService } from "@asr/db";

type Tracking = Parameters<typeof saveConversionTracking>[3];

/**
 * Everything a booking needs before it's placed (the public booking page and the MCP book_appointment tool): busy
 * times in the connected Google / Outlook calendars around the start (the calendar's and each host's), and the price
 * of a paid calendar (null when free).
 */
export async function bookingContext(calendarId: string, startsAt: string) {
  const start = new Date(startsAt);
  if (Number.isNaN(start.getTime())) return { extra: [], memberBusy: new Map(), price: null };
  const around = [new Date(start.getTime() - 86_400_000), new Date(start.getTime() + 86_400_000)] as const;
  const [extra, memberBusy, price] = await withService(getDatabase(), (tx) =>
    Promise.all([externalBusy(tx, calendarId, ...around), memberExternalBusy(tx, calendarId, ...around), bookingPrice(tx, calendarId)]),
  );
  return { extra, memberBusy, price };
}

/** Places a booking through the public path (withAnon: the slot must be open, as on the booking page). */
export async function placeBooking(calendarId: string, input: Parameters<typeof bookAppointment>[2], ctx: Awaited<ReturnType<typeof bookingContext>>) {
  return withAnon(getDatabase(), (tx) => bookAppointment(tx, calendarId, input, ctx.extra, ctx.memberBusy));
}

/**
 * After a free booking: remembers the site for the visitor's manage link (confirmation and reminder emails), saves the
 * visitor's tracking, and adds it to the connected Google / Outlook calendar, which also makes the Google Meet (or Zoom)
 * link when the calendar asks for one. None of it fails the booking.
 */
export async function finishFreeBooking(appointmentId: string, origin: string, tracking?: Tracking) {
  return withService(getDatabase(), async (tx) => {
    await setAppointmentOrigin(tx, appointmentId, origin).catch((e) => console.error("origin not saved", e));
    if (tracking) await saveConversionTracking(tx, "appointment", appointmentId, tracking).catch((e) => console.error("tracking not saved", e));
    const calendarSync = await pushAppointment(tx, appointmentId);
    const meetingUrl = (await getManagedAppointment(tx, manageToken(appointmentId)))?.meetingUrl ?? null;
    return { manageUrl: manageUrl(origin, appointmentId), meetingUrl, calendarSync };
  });
}
