import { bookAppointment, bookingPrice, externalBusy, getManagedAppointment, manageToken, manageUrl, memberExternalBusy, pushAppointment, saveConversionTracking, setAppointmentAfterUrl, setAppointmentOrigin, startBookingCheckout, UserFacingError } from "@asr/core";
import { getDatabase, withAnon, withService } from "@asr/db";
import { ZodError } from "zod";
import { requestTracking } from "@/lib/tracker";

export const dynamic = "force-dynamic";

const hits = new Map<string, number[]>();
function tooMany(key: string) {
  const now = Date.now();
  const recent = (hits.get(key) ?? []).filter((t) => now - t < 600_000);
  recent.push(now);
  hits.set(key, recent);
  if (hits.size > 5000) hits.clear();
  return recent.length > 6;
}

/**
 * Public booking endpoint (booking page, embeds and page sections). A paid calendar holds the slot and answers with
 * the checkout link (`checkoutUrl`); the booking is confirmed when the payment is.
 */
export async function POST(request: Request, { params }: { params: Promise<{ calendarId: string }> }) {
  const { calendarId } = await params;
  const text = await request.text();
  if (text.length > 20_000) return Response.json({ error: "Too much data." }, { status: 413 });
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(text);
  } catch {
    return Response.json({ error: "Invalid request." }, { status: 400 });
  }
  if (typeof body.hp === "string" && body.hp.trim()) return Response.json({ ok: true });
  const ip = (request.headers.get("x-forwarded-for") ?? "").split(",")[0]!.trim() || "unknown";
  if (tooMany(`${calendarId}:${ip}`)) return Response.json({ error: "Too many attempts. Please try again later." }, { status: 429 });
  const tracking = requestTracking(request, body.tracking);
  try {
    const db = getDatabase();
    const start = new Date(String(body.startsAt ?? ""));
    const around = [new Date(start.getTime() - 86_400_000), new Date(start.getTime() + 86_400_000)] as const;
    const [extra, memberBusy, price] = Number.isNaN(start.getTime())
      ? [[], new Map(), null]
      : await withService(db, (tx) => Promise.all([externalBusy(tx, calendarId, ...around), memberExternalBusy(tx, calendarId, ...around), bookingPrice(tx, calendarId)]));
    const { appointmentId } = await withAnon(db, (tx) =>
      bookAppointment(
        tx,
        calendarId,
        {
          startsAt: String(body.startsAt ?? ""),
          name: String(body.name ?? ""),
          email: String(body.email ?? ""),
          phone: String(body.phone ?? ""),
          notes: String(body.notes ?? ""),
          answers: body.answers && typeof body.answers === "object" && !Array.isArray(body.answers) ? Object.fromEntries(Object.entries(body.answers as Record<string, unknown>).slice(0, 20).map(([k, v]) => [k, String(v ?? "")])) : {},
        },
        extra,
        memberBusy,
      ),
    );
    // Remember the site for the visitor's cancel / reschedule link, and add it to the connected
    // Google / Outlook calendar (neither fails the booking).
    const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host") ?? new URL(request.url).host;
    const origin = `${request.headers.get("x-forwarded-proto") ?? (host.startsWith("localhost") ? "http" : "https")}://${host}`;
    if (price) {
      await withService(db, async (tx) => {
        await setAppointmentOrigin(tx, appointmentId, origin).catch((e) => console.error("origin not saved", e));
        await saveConversionTracking(tx, "appointment", appointmentId, tracking).catch((e) => console.error("tracking not saved", e));
      });
      // On a funnel page: its next step (this site only), where /pay/return sends them once paid. Its own transaction,
      // so a failure here can't undo the origin and tracking saved above.
      const next = body.next;
      if (typeof next === "string" && next.startsWith(`${origin}/`)) {
        await withService(db, (tx) => setAppointmentAfterUrl(tx, appointmentId, next)).catch((e) => console.error("next step not saved", e));
      }
      // Cancelling on the provider's page comes back to where they booked (this site only).
      const referer = request.headers.get("referer");
      const cancelUrl = referer && referer.startsWith(`${origin}/`) ? referer : `${origin}/book/${calendarId}`;
      const checkoutUrl = await startBookingCheckout((fn) => withService(db, fn), {
        appointmentId,
        productId: price.productId,
        customer: { name: String(body.name ?? ""), email: String(body.email ?? ""), phone: String(body.phone ?? "") },
        origin,
        cancelUrl,
        tracking,
      });
      return Response.json({ ok: true, checkoutUrl, eventId: tracking.event_id });
    }
    const meetingUrl = await withService(db, async (tx) => {
      await setAppointmentOrigin(tx, appointmentId, origin).catch((e) => console.error("origin not saved", e));
      await saveConversionTracking(tx, "appointment", appointmentId, tracking).catch((e) => console.error("tracking not saved", e));
      await pushAppointment(tx, appointmentId); // also makes the Google Meet link when the calendar asks for one
      return (await getManagedAppointment(tx, manageToken(appointmentId)))?.meetingUrl ?? null;
    });
    return Response.json({ ok: true, manageUrl: manageUrl(origin, appointmentId), meetingUrl, eventId: tracking.event_id });
  } catch (error) {
    if (error instanceof ZodError) return Response.json({ error: error.issues[0]?.message ?? "Check your details." }, { status: 422 });
    if (error instanceof UserFacingError) return Response.json({ error: error.message }, { status: 409 });
    console.error("booking failed", error);
    return Response.json({ error: "Something went wrong. Please try again." }, { status: 500 });
  }
}
