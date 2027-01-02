import { BOOKING_GATE_MESSAGE, bookingGate, bookingLengths, checkTimeZone, questionInputName, slotDays, withLength } from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import { loadBookingCalendar } from "@/lib/page-forms";

export const dynamic = "force-dynamic";

const CORS = { "access-control-allow-origin": "*", "cache-control": "no-store" } as const;

/**
 * A calendar's open times as data, for booking forms in a page's own design (docs/CUSTOM-PAGES.md "Booking from your
 * own design"): `?tz=` groups them by the visitor's dates (default: the calendar's time zone), `?days=` shortens the
 * window, `?duration=` gives the times for one of the calendar's lengths to choose from (`lengths`). The same times and
 * questions the booking page shows; nothing private (no bookings, no names).
 */
export async function GET(request: Request, { params }: { params: Promise<{ calendarId: string }> }) {
  const { calendarId } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(calendarId)) return Response.json({ error: "No such calendar." }, { status: 404, headers: CORS });
  const url = new URL(request.url);
  const cal = await loadBookingCalendar(calendarId).catch(() => null);
  if (!cal || cal.status !== "active") return Response.json({ error: "This calendar isn't taking bookings right now." }, { status: 404, headers: CORS });
  // Only for people who passed an AI-checked form: `?asr_c=` is their signed contact link (docs/CALENDARS.md).
  if (cal.gated && !(await withService(getDatabase(), (tx) => bookingGate(tx, calendarId, url.searchParams.get("asr_c")))).open)
    return Response.json({ error: BOOKING_GATE_MESSAGE, gated: true }, { status: 403, headers: CORS });
  const timeZone = checkTimeZone(url.searchParams.get("tz")) ?? cal.timezone;
  const days = Number(url.searchParams.get("days")) || undefined;
  const lengths = bookingLengths(cal);
  const asked = url.searchParams.get("duration");
  const length = asked ? Number(asked) : cal.durationMinutes;
  if (!lengths.includes(length)) return Response.json({ error: `Pick one of the lengths on offer: ${lengths.join(", ")} minutes.` }, { status: 400, headers: CORS });
  return Response.json(
    {
      calendar: {
        id: cal.id,
        name: cal.name,
        durationMinutes: cal.durationMinutes,
        lengths,
        timeZone: cal.timezone,
        price: cal.price,
        questions: cal.bookingQuestions.map((q) => ({ id: q.id, label: q.label, inputName: questionInputName(q), kind: q.kind, required: q.required, options: q.options })),
      },
      timeZone,
      durationMinutes: length,
      days: slotDays(withLength(cal, length), timeZone, { days: days && days > 0 ? Math.min(days, 366) : undefined }),
    },
    { headers: CORS },
  );
}
