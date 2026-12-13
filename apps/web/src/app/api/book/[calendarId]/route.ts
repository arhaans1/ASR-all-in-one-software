import { bookAppointment, bookingAnswersByName, bookingPrice, contactLinkPerson, externalBusy, getManagedAppointment, getPublicCalendar, isAccountPage, manageToken, manageUrl, memberExternalBusy, pushAppointment, saveConversionTracking, setAppointmentAfterUrl, setAppointmentOrigin, startBookingCheckout, UserFacingError, verifyContactLinkToken, CONTACT_LINK_PARAM } from "@asr/core";
import { getDatabase, withAnon, withService } from "@asr/db";
import { after } from "next/server";
import { ZodError } from "zod";
import { sendBookingMessagesNow } from "@/lib/booking-messages";
import { corsPreflight, PUBLIC_CORS } from "@/lib/cors";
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

/** Booking forms in a page's own design call this from any address, sandboxed website pages included (booking.js). */
export const OPTIONS = corsPreflight;

/**
 * Public booking endpoint (booking page, embeds, page sections and booking.js forms). A paid calendar holds the slot and
 * answers with the checkout link (`checkoutUrl`); the booking is confirmed when the payment is.
 */
export async function POST(request: Request, ctx: { params: Promise<{ calendarId: string }> }) {
  const res = await book(request, ctx);
  for (const [k, v] of Object.entries(PUBLIC_CORS)) res.headers.set(k, v);
  return res;
}

async function book(request: Request, { params }: { params: Promise<{ calendarId: string }> }) {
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
    // booking.js (docs/CUSTOM-PAGES.md "Booking from your own design"): answers by the page's input names, and a
    // contact link from the form before (asr_c) books that contact without asking their details again.
    const cal = await withAnon(db, (tx) => getPublicCalendar(tx, calendarId));
    const link = verifyContactLinkToken(body.contact_token);
    const known = link && cal && link.subAccountId === cal.subAccountId ? await withService(db, (tx) => contactLinkPerson(tx, link.contactId, link.subAccountId)).catch(() => null) : null;
    const given = (k: string) => (typeof body[k] === "string" ? (body[k] as string).trim() : "");
    const name = given("name") || [known?.firstName, known?.lastName].filter(Boolean).join(" ");
    const email = given("email") || (given("phone") ? "" : (known?.email ?? ""));
    const phone = given("phone") || (given("email") ? "" : (known?.phone ?? ""));
    const rawAnswers = body.answers && typeof body.answers === "object" && !Array.isArray(body.answers) ? (body.answers as Record<string, unknown>) : {};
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
          name,
          email,
          phone,
          notes: String(body.notes ?? ""),
          answers: bookingAnswersByName(cal?.bookingQuestions ?? [], rawAnswers),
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
        customer: { name, email, phone },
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
    // The confirmation email goes out now (with the Meet link made above), not at the next jobs tick.
    after(() => sendBookingMessagesNow(appointmentId));
    // booking.js: the page to go to next (data-asr-redirect, else the calendar's page after booking), on this account's
    // own pages only, with the contact link passed on.
    const nextUrl = typeof body.next === "string" && body.next.length < 2000 ? body.next : null;
    let redirectUrl: string | null = null;
    if (nextUrl && cal && (await withAnon(db, (tx) => isAccountPage(tx, nextUrl, cal.subAccountId)))) redirectUrl = nextUrl;
    else if (typeof body.next === "string" && cal?.redirectUrl?.startsWith("https://")) redirectUrl = cal.redirectUrl;
    if (redirectUrl && link && known) {
      try {
        const u = new URL(redirectUrl);
        u.searchParams.set(CONTACT_LINK_PARAM, String(body.contact_token));
        redirectUrl = u.toString();
      } catch {}
    }
    return Response.json({ ok: true, manageUrl: manageUrl(origin, appointmentId), meetingUrl, eventId: tracking.event_id, ...(redirectUrl ? { redirectUrl } : {}) });
  } catch (error) {
    if (error instanceof ZodError) return Response.json({ error: error.issues[0]?.message ?? "Check your details." }, { status: 422 });
    if (error instanceof UserFacingError) return Response.json({ error: error.message }, { status: 409 });
    console.error("booking failed", error);
    return Response.json({ error: "Something went wrong. Please try again." }, { status: 500 });
  }
}
