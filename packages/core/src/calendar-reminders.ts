/**
 * Booking messages and the visitor's manage link.
 *
 * - The jobs tick sends due confirmations and reminders (email from the client's mail account,
 *   WhatsApp through the QR-linked number or an approved API template), run with the service role.
 * - Every booking gets a signed link (/book/manage/<token>) where the visitor can cancel or pick a
 *   new time, as the calendar allows. The app checks the signature before any service call.
 */
import type { UserTx } from "@asr/db";
import { createHmac, timingSafeEqual } from "node:crypto";
import { sql } from "drizzle-orm";
import { everyoneFreeAt, isSlotOpen, leaveOut, membersFreeAt, openOwnDay, withLength, type Busy, type TeamMember } from "./availability";
import { DEFAULT_CONFIRM_BODY, DEFAULT_CONFIRM_SUBJECT, fillBooking, formatBookingParts, formatBookingTime, notificationsOn, parseNotifications, type CalendarNotifications, type NotificationTemplate } from "./calendar-notifications";
import { clientOriginsForRun } from "./client-origin";
import type { EmailPresentation } from "./email-layout";
import { DAY_FULL, DAY_FULL_MESSAGE, pgUuidArray, type PublicCalendar } from "./calendars";
import { deliverMessage, type QueuedMessage } from "./conversations";
import { UserFacingError } from "./errors";
import { queueLimit } from "./plans";

type Runner = <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>;
type Deps = Parameters<typeof deliverMessage>[2];

// ── Manage link ─────────────────────────────────────────────────────────────────────────

function manageKey() {
  const raw = process.env.APP_ENCRYPTION_KEY;
  if (!raw) throw new Error("APP_ENCRYPTION_KEY is not set");
  return createHmac("sha256", Buffer.from(raw, "base64")).update("appointment-manage").digest();
}
export const manageToken = (appointmentId: string) => `${appointmentId}.${createHmac("sha256", manageKey()).update(appointmentId).digest("base64url").slice(0, 22)}`;
export function verifyManageToken(token: string): string | null {
  const [id, sig, ...rest] = token.split(".");
  if (!id || !sig || rest.length || !/^[0-9a-f-]{36}$/i.test(id)) return null;
  const expected = manageToken(id).split(".")[1]!;
  return sig.length === expected.length && timingSafeEqual(Buffer.from(sig), Buffer.from(expected)) ? id : null;
}
export const manageUrl = (origin: string, appointmentId: string) => `${origin}/book/manage/${manageToken(appointmentId)}`;

/** Remembers the site the visitor booked on (service role). */
export async function setAppointmentOrigin(tx: UserTx, appointmentId: string, origin: string) {
  await tx.execute(sql`select app.appointment_set_origin(${appointmentId}::uuid, ${origin})`);
}

// ── Sending ─────────────────────────────────────────────────────────────────────────────

type Due = {
  appointment_id: string;
  agency_id: string;
  sub_account_id: string;
  contact_id: string;
  kind: string;
  email: string | null;
  phone: string | null;
  first_name: string | null;
  unsubscribed: boolean;
  calendar_name: string;
  starts_at: string | Date;
  ends_at: string | Date;
  timezone: string;
  location: string | null;
  origin: string | null;
  notifications: unknown;
  business_name: string;
  plan: string | null;
  meeting_url: string | null;
  host_name: string | null;
  /** The booked team member (round robin) or the calendar's owner: WhatsApp (QR) messages go from their number. */
  host_user_id: string | null;
};

// A moved booking: the calendar's own confirmation text when it was changed, else these.
const RESCHEDULED_SUBJECT = "Rescheduled: {{calendar}} on {{date_time}}";
const RESCHEDULED_BODY = "Hi {{first_name}},\n\nYour booking has moved. You're now booked for {{calendar}} on {{date_time}}.\n{{location}}\n\nNeed to change it? {{manage_link}}\n\n{{business}}";
const CANCELLED_SUBJECT = "Cancelled: {{calendar}} on {{date_time}}";
const CANCELLED_BODY = "Hi {{first_name}},\n\nYour {{calendar}} on {{date_time}} has been cancelled.\n\n{{business}}";

/**
 * The messages one due item turns into (pure; exported for tests). Kinds: "confirmation" (a new booking),
 * "rescheduled" (its new time, after a move), "cancelled" (email only) and "r:<minutes>" reminders.
 */
export function bookingMessages(
  r: Pick<Due, "kind" | "email" | "phone" | "first_name" | "unsubscribed" | "calendar_name" | "starts_at" | "timezone" | "location" | "business_name" | "appointment_id" | "origin"> &
    Partial<Pick<Due, "meeting_url" | "host_name" | "host_user_id">> & { notifications: CalendarNotifications },
) {
  const n = r.notifications;
  const rescheduled = r.kind === "rescheduled";
  const cancelled = r.kind === "cancelled";
  const confirmation = r.kind === "confirmation" || rescheduled;
  const fields = {
    first_name: r.first_name || "there",
    calendar: r.calendar_name,
    date_time: formatBookingTime(r.starts_at, r.timezone),
    // {{location}} also carries the meeting link, so the default texts include it.
    location: [r.location, r.meeting_url && `Join online: ${r.meeting_url}`].filter(Boolean).join("\n"),
    meeting_link: r.meeting_url ?? "",
    host_name: r.host_name ?? "",
    manage_link: r.origin && (n.allowCancel || n.allowReschedule) ? manageUrl(r.origin, r.appointment_id) : "",
    business: r.business_name,
  };
  const subjectText = cancelled ? CANCELLED_SUBJECT : rescheduled ? (n.confirmSubject === DEFAULT_CONFIRM_SUBJECT ? RESCHEDULED_SUBJECT : n.confirmSubject) : confirmation ? n.confirmSubject : n.reminderSubject;
  const bodyText = cancelled ? CANCELLED_BODY : rescheduled ? (n.confirmBody === DEFAULT_CONFIRM_BODY ? RESCHEDULED_BODY : n.confirmBody) : confirmation ? n.confirmBody : n.reminderBody;
  const subject = fillBooking(subjectText, fields);
  const body = fillBooking(bodyText, fields);
  const when = formatBookingParts(r.starts_at, r.timezone);
  const details: EmailPresentation["details"] = [
    { label: "Date", value: when.date },
    { label: "Time", value: when.time },
  ];
  if (!cancelled && r.meeting_url) details.push({ label: "Join link", value: r.meeting_url });
  else if (!cancelled && r.location) details.push({ label: "Location", value: r.location });
  if (r.host_name) details.push({ label: "With", value: r.host_name });
  const link = cancelled ? "" : fields.manage_link;
  const presentation: EmailPresentation = {
    intro: cancelled
      ? `Hi ${fields.first_name},\n\nYour ${r.calendar_name} has been cancelled.`
      : rescheduled
        ? `Hi ${fields.first_name},\n\nYour booking has moved. You're now booked for ${r.calendar_name}.`
        : confirmation
          ? `Hi ${fields.first_name},\n\nYou're booked for ${r.calendar_name}.`
          : `Hi ${fields.first_name},\n\nThis is a reminder of your ${r.calendar_name}.`,
    details,
    button: link ? { label: "View booking", url: link } : null,
    secondaryLink: link ? { label: "Reschedule or cancel", url: link } : null,
    signoff: cancelled ? "Thank you," : "See you soon,",
  };
  const out: Omit<QueuedMessage, "messageId" | "subAccountId">[] = [];
  if (n.email && r.email && !r.unsubscribed) out.push({ channel: "email", to: r.email, subject, body, presentation });
  // A cancellation is told by email only (WhatsApp has no template for it).
  if (cancelled) return out;
  const phone = r.phone && r.phone.replace(/\D/g, "").length >= 8 ? r.phone : null;
  if (phone && n.whatsapp === "qr") out.push({ channel: "whatsapp_qr", to: phone, subject: null, body, ...(r.host_user_id ? { qr: { userId: r.host_user_id } } : {}) });
  const tpl: NotificationTemplate | null = confirmation ? n.confirmTemplate : n.reminderTemplate;
  if (phone && n.whatsapp === "api" && tpl?.name) {
    const fill = (s: string) => fillBooking(s, fields);
    const template = { name: tpl.name, language: tpl.language, params: tpl.params.map(fill), header: tpl.header ? fill(tpl.header) : null, urlButtons: tpl.urlButtons.map((b) => ({ index: b.index, param: fill(b.param) })) };
    out.push({ channel: "whatsapp", to: phone, subject: null, body: `[Template ${template.name}] ${template.params.join(" · ")}`, template });
  }
  return out;
}

/**
 * Sends due booking confirmations, "rescheduled" and "cancelled" notices and reminders: from the jobs tick, and for one
 * booking right after the visitor books, moves or cancels it (`appointmentId`). Each is claimed first, so a crash never
 * sends twice and the tick and the visitor's request never both send it.
 */
export async function runAppointmentReminders(run: Runner, deps: Deps = {}, appointmentId: string | null = null) {
  const due = await run((tx) => tx.execute<Due>(sql`select * from app.appointment_messages_due(100, ${appointmentId}::uuid)`));
  // The manage link opens on the site they booked on while it's still the client's, else its working domain, else the app's.
  const originsFor = clientOriginsForRun(run);
  let sent = 0;
  for (const r of due) {
    const notifications = parseNotifications(r.notifications);
    const [claim] = await run((tx) => tx.execute<{ ok: boolean }>(sql`select app.appointment_claim_message(${r.appointment_id}::uuid, ${r.kind}) as ok`));
    if (!claim?.ok) continue;
    if (!notificationsOn(notifications)) continue;
    const origin = r.origin ? (await originsFor(r.sub_account_id, r.origin)).links : null;
    for (const m of bookingMessages({ ...r, origin, notifications })) {
      try {
        const limit = queueLimit(r.plan, m.channel);
        const result = await run(async (tx) => {
          const [row] = await tx.execute<{ id: string | null }>(sql`select app.appointment_queue_message(${r.appointment_id}::uuid, ${m.channel}, ${m.subject}, ${m.body}, ${limit}) as id`);
          if (!row?.id) return "failed" as const;
          return deliverMessage(tx, { ...m, messageId: row.id, subAccountId: r.sub_account_id }, deps);
        });
        if (result === "sent") sent += 1;
      } catch (error) {
        // Plan limit reached or a database hiccup: skip this message, keep going.
        console.error("booking message failed", error);
      }
    }
  }
  return { due: due.length, sent };
}

// ── The visitor's manage page (service role, after verifying the token) ─────────────────

export type ManagedAppointment = {
  id: string;
  status: string;
  startsAt: Date;
  endsAt: Date;
  firstName: string | null;
  calendarId: string;
  calendarName: string;
  calendarActive: boolean;
  timezone: string;
  location: string | null;
  meetingUrl: string | null;
  businessName: string;
  branding: { primaryColor?: string; logoUrl?: string };
  canCancel: boolean;
  canReschedule: boolean;
  /** Set when the visitor may no longer change it: why. */
  locked: string | null;
};

export async function getManagedAppointment(tx: UserTx, token: string): Promise<ManagedAppointment | null> {
  const id = verifyManageToken(token);
  if (!id) return null;
  const [r] = await tx.execute<Record<string, unknown>>(sql`select * from app.public_appointment(${id}::uuid)`);
  if (!r) return null;
  const n = parseNotifications(r.notifications);
  const startsAt = new Date(r.starts_at as string);
  const booked = r.status === "booked" && startsAt.getTime() > Date.now();
  const late = startsAt.getTime() < Date.now() + n.manageCutoffHours * 3_600_000;
  const locked = !booked ? null : late && (n.allowCancel || n.allowReschedule) ? `Changes can't be made online within ${n.manageCutoffHours} hour${n.manageCutoffHours === 1 ? "" : "s"} of the start.` : null;
  return {
    id,
    status: r.status as string,
    startsAt,
    endsAt: new Date(r.ends_at as string),
    firstName: (r.first_name as string | null) ?? null,
    calendarId: r.calendar_id as string,
    calendarName: r.calendar_name as string,
    calendarActive: r.calendar_status === "active",
    timezone: r.timezone as string,
    location: (r.location as string | null) ?? null,
    meetingUrl: typeof r.meeting_url === "string" && r.meeting_url.startsWith("https://") ? r.meeting_url : null,
    businessName: r.business_name as string,
    branding: (r.branding as ManagedAppointment["branding"]) ?? {},
    canCancel: booked && !late && n.allowCancel,
    canReschedule: booked && !late && n.allowReschedule && r.calendar_status === "active",
    locked,
  };
}

/** A cancel reason as saved: trimmed, at most 500 characters, null when empty. */
export function cancelReason(reason: string | null | undefined): string | null {
  const t = (reason ?? "").trim().slice(0, 500);
  return t || null;
}

const MANAGE_ERRORS: Record<string, string> = {
  gone: "This booking has already been cancelled or has passed.",
  off: "This booking can't be changed online. Please contact us directly.",
  late: "It's too close to the start to change this booking online. Please contact us directly.",
  window: "That time can't be booked. Please pick another.",
  taken: "Someone just booked that time. Please pick another.",
};

/** Cancels through the visitor's signed link; `reason` (optional, up to 500 characters) is saved on the booking. */
export async function cancelManagedAppointment(tx: UserTx, token: string, reason?: string | null) {
  const id = verifyManageToken(token);
  if (!id) throw new UserFacingError("This link isn't valid.");
  const why = cancelReason(reason);
  const [r] = await tx.execute<{ result: string }>(sql`select app.cancel_appointment_public(${id}::uuid, ${why}::text) as result`);
  if (r?.result !== "ok") throw new UserFacingError(MANAGE_ERRORS[r?.result ?? "gone"] ?? MANAGE_ERRORS.gone!);
  return id;
}

/**
 * Moves the booking. `calendar` and `busy` come from the public booking data (bookings plus the
 * connected calendar's busy times); the booking's own time is left out so nearby slots stay open.
 */
export async function rescheduleManagedAppointment(
  tx: UserTx,
  token: string,
  startsAt: string,
  calendar: PublicCalendar,
  busy: Busy[],
  own: { startsAt: Date; endsAt: Date },
  team: TeamMember[] = [],
) {
  const id = verifyManageToken(token);
  if (!id) throw new UserFacingError("This link isn't valid.");
  const start = new Date(startsAt);
  if (Number.isNaN(start.getTime())) throw new UserFacingError("Pick a time.");
  // Most bookings a day: this booking still counts on its own day, so moving within that day stays possible.
  // It keeps its own length (the visitor may have picked one of the calendar's lengths).
  calendar = withLength(openOwnDay(calendar, own.startsAt), Math.round((own.endsAt.getTime() - own.startsAt.getTime()) / 60_000));
  const notOwn = (list: Busy[]) => list.filter((b) => !(b.start.getTime() === own.startsAt.getTime() && b.end.getTime() === own.endsAt.getTime()));
  let members: string[] | null = null;
  if (calendar.kind === "round_robin") {
    members = membersFreeAt(calendar, team.map((m) => ({ ...m, busy: notOwn(m.busy) })), notOwn(busy), start);
    if (!members.length) throw new UserFacingError("That time isn't available any more. Please pick another.");
  } else if (calendar.kind === "collective") {
    if (!everyoneFreeAt(calendar, team.map((m) => ({ ...m, busy: notOwn(m.busy) })), notOwn(busy), start)) throw new UserFacingError("That time isn't available any more. Please pick another.");
  } else {
    const left = leaveOut(calendar, busy, { start: own.startsAt, end: own.endsAt });
    if (!isSlotOpen(left.cal, left.busy, start)) throw new UserFacingError("That time isn't available any more. Please pick another.");
  }
  // The visitor's move counts against the calendar's most bookings a day (the database checks it: app.appointment_day_limit).
  await tx.execute(sql`select set_config('app.booking_limits', 'on', true)`);
  let r: { result: string } | undefined;
  try {
    [r] = await tx.execute<{ result: string }>(
      sql`select app.reschedule_appointment_public(${id}::uuid, ${start.toISOString()}::timestamptz, ${members ? pgUuidArray(members) : sql`null::uuid[]`}) as result`,
    );
  } catch (error) {
    if ((error as { cause?: { code?: string } }).cause?.code === DAY_FULL) throw new UserFacingError(DAY_FULL_MESSAGE);
    throw error;
  }
  if (r?.result !== "ok") throw new UserFacingError(MANAGE_ERRORS[r?.result ?? "gone"] ?? MANAGE_ERRORS.gone!);
  return { id, start };
}
