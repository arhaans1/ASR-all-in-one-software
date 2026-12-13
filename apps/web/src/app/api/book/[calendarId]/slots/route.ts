import { checkTimeZone, questionInputName, slotDays } from "@asr/core";
import { loadBookingCalendar } from "@/lib/page-forms";

export const dynamic = "force-dynamic";

const CORS = { "access-control-allow-origin": "*", "cache-control": "no-store" } as const;

/**
 * A calendar's open times as data, for booking forms in a page's own design (docs/CUSTOM-PAGES.md "Booking from your
 * own design"): `?tz=` groups them by the visitor's dates (default: the calendar's time zone), `?days=` shortens the
 * window. The same times and questions the booking page shows; nothing private (no bookings, no names).
 */
export async function GET(request: Request, { params }: { params: Promise<{ calendarId: string }> }) {
  const { calendarId } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(calendarId)) return Response.json({ error: "No such calendar." }, { status: 404, headers: CORS });
  const url = new URL(request.url);
  const cal = await loadBookingCalendar(calendarId).catch(() => null);
  if (!cal || cal.status !== "active") return Response.json({ error: "This calendar isn't taking bookings right now." }, { status: 404, headers: CORS });
  const timeZone = checkTimeZone(url.searchParams.get("tz")) ?? cal.timezone;
  const days = Number(url.searchParams.get("days")) || undefined;
  return Response.json(
    {
      calendar: {
        id: cal.id,
        name: cal.name,
        durationMinutes: cal.durationMinutes,
        timeZone: cal.timezone,
        price: cal.price,
        questions: cal.bookingQuestions.map((q) => ({ id: q.id, label: q.label, inputName: questionInputName(q), kind: q.kind, required: q.required, options: q.options })),
      },
      timeZone,
      days: slotDays(cal, timeZone, { days: days && days > 0 ? Math.min(days, 366) : undefined }),
    },
    { headers: CORS },
  );
}
