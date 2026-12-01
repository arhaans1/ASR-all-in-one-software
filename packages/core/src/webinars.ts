import { contacts, webinarRegistrations, webinars, type UserTx } from "@asr/db";
import { and, desc, eq, sql } from "drizzle-orm";
import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { deliverMessage } from "./conversations";
import { isPermissionDenied, UserFacingError } from "./errors";
import type { TransportFactory } from "./messaging-providers";
import { safeHref } from "./page-schema";
import { isValidSession, type WebinarTiming } from "./webinar-schedule";

type Scope = { agencyId: string; subAccountId: string; userId: string };
const denied = (e: unknown): never => {
  if (isPermissionDenied(e)) throw new UserFacingError("Only admins can change webinars.");
  throw e;
};
const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use HH:MM");
const httpsUrl = z.string().trim().max(1000).refine((v) => v === "" || safeHref(v)?.startsWith("https://"), "Use a full https:// link");

export async function listWebinars(tx: UserTx, subAccountId: string) {
  return tx
    .select({
      id: webinars.id,
      title: webinars.title,
      kind: webinars.kind,
      status: webinars.status,
      startsAt: webinars.startsAt,
      dailyTimes: webinars.dailyTimes,
      registered: sql<number>`(select count(*)::int from ${webinarRegistrations} r where r.webinar_id = webinars.id)`,
      attended: sql<number>`(select count(*)::int from ${webinarRegistrations} r where r.webinar_id = webinars.id and r.attended_at is not null)`,
      clicked: sql<number>`(select count(*)::int from ${webinarRegistrations} r where r.webinar_id = webinars.id and r.offer_clicked_at is not null)`,
    })
    .from(webinars)
    .where(eq(webinars.subAccountId, subAccountId))
    .orderBy(desc(webinars.createdAt));
}

export async function getWebinar(tx: UserTx, subAccountId: string, id: string) {
  const [w] = await tx.select().from(webinars).where(and(eq(webinars.subAccountId, subAccountId), eq(webinars.id, id)));
  return w ?? null;
}

export async function createWebinar(tx: UserTx, scope: Scope, title: string) {
  try {
    const [row] = await tx
      .insert(webinars)
      .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, title: z.string().trim().min(1, "Name the webinar").max(200).parse(title), dailyTimes: ["11:00", "19:00"], createdBy: scope.userId })
      .returning({ id: webinars.id });
    return row!.id;
  } catch (e) {
    return denied(e);
  }
}

export const webinarInput = z
  .object({
    title: z.string().trim().min(1, "Name the webinar").max(200),
    description: z.string().trim().max(3000),
    kind: z.enum(["live", "evergreen"]),
    status: z.enum(["draft", "published"]),
    videoUrl: httpsUrl,
    durationMinutes: z.coerce.number().int().min(5).max(600),
    timezone: z.string().min(1),
    startsAt: z.string().nullable(),
    dailyTimes: z.array(hhmm).max(12),
    offerLabel: z.string().trim().max(60),
    offerUrl: httpsUrl,
    offerAtMinute: z.coerce.number().int().min(0).max(600),
    replayHours: z.coerce.number().int().min(0).max(720),
    tags: z.array(z.string().trim().min(1).max(50)).max(20),
  })
  .superRefine((v, ctx) => {
    if (v.kind === "live" && (!v.startsAt || Number.isNaN(Date.parse(v.startsAt)))) ctx.addIssue({ code: "custom", message: "Pick the date and time of the live session", path: ["startsAt"] });
    if (v.kind === "evergreen" && v.dailyTimes.length === 0) ctx.addIssue({ code: "custom", message: "Add at least one daily session time", path: ["dailyTimes"] });
    if (v.status === "published" && !v.videoUrl) ctx.addIssue({ code: "custom", message: "Add the video or stream link before publishing", path: ["videoUrl"] });
    if (v.offerUrl && !v.offerLabel) ctx.addIssue({ code: "custom", message: "Add the offer button text", path: ["offerLabel"] });
  });

export async function updateWebinar(tx: UserTx, subAccountId: string, id: string, input: z.input<typeof webinarInput>) {
  const d = webinarInput.parse(input);
  try {
    new Intl.DateTimeFormat("en", { timeZone: d.timezone });
  } catch {
    throw new UserFacingError("Unknown time zone");
  }
  await tx
    .update(webinars)
    .set({
      title: d.title,
      description: d.description || null,
      kind: d.kind,
      status: d.status,
      videoUrl: d.videoUrl || null,
      durationMinutes: d.durationMinutes,
      timezone: d.timezone,
      startsAt: d.kind === "live" && d.startsAt ? new Date(d.startsAt) : null,
      dailyTimes: [...new Set(d.dailyTimes)].sort(),
      offer: d.offerUrl ? { label: d.offerLabel, url: d.offerUrl, atMinute: d.offerAtMinute } : null,
      replayHours: d.replayHours,
      tags: d.tags,
    })
    .where(and(eq(webinars.subAccountId, subAccountId), eq(webinars.id, id)))
    .catch(denied);
}

export async function deleteWebinar(tx: UserTx, subAccountId: string, id: string) {
  await tx.delete(webinars).where(and(eq(webinars.subAccountId, subAccountId), eq(webinars.id, id))).catch(denied);
}

export async function listRegistrations(tx: UserTx, webinarId: string) {
  return tx
    .select({
      id: webinarRegistrations.id,
      contactId: webinarRegistrations.contactId,
      sessionAt: webinarRegistrations.sessionAt,
      registeredAt: webinarRegistrations.registeredAt,
      attendedAt: webinarRegistrations.attendedAt,
      offerClickedAt: webinarRegistrations.offerClickedAt,
      name: sql<string>`coalesce(nullif(trim(concat_ws(' ', ${contacts.firstName}, ${contacts.lastName})), ''), ${contacts.email}, 'Contact')`,
      email: contacts.email,
    })
    .from(webinarRegistrations)
    .innerJoin(contacts, eq(contacts.id, webinarRegistrations.contactId))
    .where(eq(webinarRegistrations.webinarId, webinarId))
    .orderBy(desc(webinarRegistrations.registeredAt))
    .limit(1000);
}

// ── Public (withService on the server) ──────────────────────────────────────────────────

export type PublicWebinar = WebinarTiming & { id: string; sub_account_id: string; title: string; description: string | null; status: string; business_name: string; branding: { primaryColor?: string } | null };

const one = async <T>(tx: UserTx, q: ReturnType<typeof sql>) => (await tx.execute<{ r: T }>(sql`select ${q} as r`))[0]?.r ?? null;

export async function getPublicWebinar(tx: UserTx, id: string): Promise<PublicWebinar | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const r = await one<Record<string, unknown>>(tx, sql`app.get_public_webinar(${id})`);
  if (!r) return null;
  return {
    id: r.id as string,
    sub_account_id: r.sub_account_id as string,
    title: r.title as string,
    description: r.description as string | null,
    kind: r.kind as string,
    status: r.status as string,
    durationMinutes: r.duration_minutes as number,
    timezone: r.timezone as string,
    startsAt: r.starts_at as string | null,
    dailyTimes: (r.daily_times as string[]) ?? [],
    business_name: r.business_name as string,
    branding: r.branding as PublicWebinar["branding"],
  };
}

function roomKey() {
  const raw = process.env.APP_ENCRYPTION_KEY;
  if (!raw) throw new Error("APP_ENCRYPTION_KEY is not set");
  return createHmac("sha256", Buffer.from(raw, "base64")).update("webinar-room").digest();
}
export const roomToken = (registrationId: string) => `${registrationId}.${createHmac("sha256", roomKey()).update(registrationId).digest("base64url").slice(0, 22)}`;
export function verifyRoomToken(token: string): string | null {
  const [id, sig] = token.split(".");
  if (!id || !sig || !/^[0-9a-f-]{36}$/i.test(id)) return null;
  const expected = roomToken(id).split(".")[1]!;
  return sig.length === expected.length && timingSafeEqual(Buffer.from(sig), Buffer.from(expected)) ? id : null;
}

export const registrationInput = z.object({
  name: z.string().trim().min(1, "Enter your name").max(120),
  email: z.string().trim().toLowerCase().pipe(z.email("Enter a valid email")),
  phone: z.string().trim().max(40),
  sessionAt: z.iso.datetime({ offset: true }),
});

/** Registers a visitor; returns the signed room link token. */
export async function registerForWebinar(tx: UserTx, webinarId: string, input: z.input<typeof registrationInput>, origin: string) {
  const d = registrationInput.parse(input);
  const w = await getPublicWebinar(tx, webinarId);
  if (!w || w.status !== "published") throw new UserFacingError("This webinar isn't open for registration.");
  const at = new Date(d.sessionAt);
  if (!isValidSession(w, at)) throw new UserFacingError("That session isn't available any more. Please pick another.");
  const [first, ...rest] = d.name.split(/\s+/);
  const id = await one<string>(tx, sql`app.register_webinar(${webinarId}, ${JSON.stringify({ first_name: first, last_name: rest.join(" "), email: d.email, phone: d.phone })}::jsonb, ${at.toISOString()}::timestamptz, ${origin})`);
  return roomToken(id!);
}

export type WebinarRoom = {
  registration_id: string;
  session_at: string;
  attended_at: string | null;
  first_name: string | null;
  webinar: { id: string; title: string; description: string | null; kind: string; video_url: string | null; duration_minutes: number; timezone: string; offer: { label: string; url: string; atMinute: number } | null; replay_hours: number; business_name: string; branding: { primaryColor?: string } | null };
};

export async function webinarRoom(tx: UserTx, token: string) {
  const id = verifyRoomToken(token);
  return id ? one<WebinarRoom>(tx, sql`app.webinar_room(${id})`) : null;
}

export async function trackWebinar(tx: UserTx, token: string, event: "seen" | "offer") {
  const id = verifyRoomToken(token);
  if (id) await tx.execute(sql`select app.webinar_track(${id}, ${event})`);
}

type Due = { registration_id: string; sub_account_id: string; contact_id: string; kind: "confirmation" | "1h" | "start"; email: string; first_name: string | null; title: string; session_at: string | Date; timezone: string; origin: string | null };
type Runner = <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>;

/** Sends due confirmation / 1-hour / starting-now emails from the client's email account. */
export async function runWebinarReminders(run: Runner, deps: { transport?: TransportFactory } = {}) {
  const due = await run((tx) => tx.execute<Due>(sql`select * from app.webinar_due_reminders(100)`));
  let sent = 0;
  for (const r of due) {
    const when = new Intl.DateTimeFormat("en-IN", { dateStyle: "full", timeStyle: "short", timeZone: r.timezone }).format(new Date(r.session_at));
    const link = r.origin ? `${r.origin}/w/room/${roomToken(r.registration_id)}` : null;
    const hi = `Hi ${r.first_name || "there"},`;
    const subject = r.kind === "confirmation" ? `You're registered: ${r.title}` : r.kind === "1h" ? `Starting in 1 hour: ${r.title}` : `We're live: ${r.title}`;
    const body =
      r.kind === "confirmation"
        ? `${hi}\n\nYou're registered for "${r.title}" on ${when} (${r.timezone}).${link ? `\n\nYour link to join:\n${link}` : ""}\n\nSee you there!`
        : r.kind === "1h"
          ? `${hi}\n\n"${r.title}" starts in about an hour (${when}).${link ? `\n\nJoin here:\n${link}` : ""}`
          : `${hi}\n\nWe're starting now!${link ? `\n\nJoin here:\n${link}` : ""}`;
    await run(async (tx) => {
      await tx.execute(sql`select app.webinar_mark_reminder(${r.registration_id}, ${r.kind})`);
      const [m] = await tx.execute<{ id: string | null }>(sql`select app.queue_system_email(${r.sub_account_id}, ${r.contact_id}, ${subject}, ${body}) as id`);
      if (m?.id) {
        await deliverMessage(tx, { messageId: m.id, subAccountId: r.sub_account_id, channel: "email", to: r.email, subject, body }, deps);
        sent += 1;
      }
    });
  }
  return { due: due.length, sent };
}
