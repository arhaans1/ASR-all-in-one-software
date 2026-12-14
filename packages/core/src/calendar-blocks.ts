import { calendarBlocks, calendars, profiles, type UserTx } from "@asr/db";
import { and, asc, eq, gt, lt, sql } from "drizzle-orm";
import { z } from "zod";
import { addDays, type Busy, zonedTimeToUtc } from "./availability";
import { listHostCandidates } from "./calendars";
import { isPermissionDenied, UserFacingError } from "./errors";

/**
 * Blocking off time (docs/CALENDARS.md "Blocking off time"; GoHighLevel's "Block off time"): one calendar, or one team
 * member on every calendar of the client account they host or are on, is busy for a while. Booking pages leave that
 * time out like busy times in a connected calendar (`timeBlocks`, read on the server with app.calendar_time_blocks);
 * the team can still book over it. Read and changed as the signed-in person: everyone with Calendars sees them, those
 * who manage the account block any calendar or anyone's time, everyone else only their own time.
 */

const MAX_MS = 31 * 86_400_000;
const OWN_TIME_ONLY = "You can block off your own time; ask someone who manages the account to block a calendar or someone else's time.";

export const calendarBlockInput = z
  .object({
    calendarId: z.uuid().nullish(),
    userId: z.uuid().nullish(),
    title: z
      .string()
      .trim()
      .max(120, "Keep the title under 120 characters.")
      .nullish()
      .transform((v) => v || null),
    startsAt: z.coerce.date({ error: "Pick when it starts." }),
    endsAt: z.coerce.date({ error: "Pick when it ends." }),
  })
  .refine((d) => !!d.calendarId !== !!d.userId, { message: "Block either a calendar or a team member." })
  .refine((d) => d.endsAt.getTime() > d.startsAt.getTime(), { message: "The end has to be after the start." })
  .refine((d) => d.endsAt.getTime() - d.startsAt.getTime() <= MAX_MS, { message: "Block at most 31 days at a time." });
export type CalendarBlockInput = z.input<typeof calendarBlockInput>;

export type CalendarBlock = {
  id: string;
  calendarId: string | null;
  calendarName: string | null;
  userId: string | null;
  userName: string | null;
  title: string | null;
  startsAt: Date;
  endsAt: Date;
};

/**
 * A blocked time from the account's local date and times (the "Block off time" form): `from` / `to` as HH:MM on
 * `date`, or the whole day (to midnight after `endDate`, the same day when not given) when `allDay`.
 */
export function blockRangeFromLocal(d: { date: string; endDate?: string | null; allDay?: boolean; from?: string | null; to?: string | null }, tz: string): { startsAt: Date; endsAt: Date } {
  const ymd = /^\d{4}-\d{2}-\d{2}$/;
  const hhmm = /^([01]\d|2[0-3]):[0-5]\d$/;
  if (!ymd.test(d.date)) throw new UserFacingError("Pick a date.");
  const last = d.endDate || d.date;
  if (!ymd.test(last) || last < d.date) throw new UserFacingError("The last day can't be before the first.");
  if (d.allDay) return { startsAt: zonedTimeToUtc(d.date, "00:00", tz), endsAt: zonedTimeToUtc(addDays(last, 1), "00:00", tz) };
  if (!d.from || !hhmm.test(d.from) || !d.to || !hhmm.test(d.to)) throw new UserFacingError("Pick the start and end times.");
  return { startsAt: zonedTimeToUtc(d.date, d.from, tz), endsAt: zonedTimeToUtc(last, d.to, tz) };
}

/** Blocks that overlap `from`–`to`, earliest first, with the calendar's or the person's name. */
export async function listCalendarBlocks(tx: UserTx, subAccountId: string, from: Date, to: Date): Promise<CalendarBlock[]> {
  return tx
    .select({
      id: calendarBlocks.id,
      calendarId: calendarBlocks.calendarId,
      calendarName: calendars.name,
      userId: calendarBlocks.userId,
      userName: sql<string | null>`coalesce(nullif(btrim(${profiles.fullName}), ''), ${profiles.email})`,
      title: calendarBlocks.title,
      startsAt: calendarBlocks.startsAt,
      endsAt: calendarBlocks.endsAt,
    })
    .from(calendarBlocks)
    .leftJoin(calendars, eq(calendars.id, calendarBlocks.calendarId))
    .leftJoin(profiles, eq(profiles.id, calendarBlocks.userId))
    .where(and(eq(calendarBlocks.subAccountId, subAccountId), lt(calendarBlocks.startsAt, to), gt(calendarBlocks.endsAt, from)))
    .orderBy(asc(calendarBlocks.startsAt), asc(calendarBlocks.createdAt))
    .limit(500);
}

/**
 * Adds a blocked time. The calendar must be the account's own and the person someone who works in it; row-level
 * security decides whether the signed-in person may block it (their own time, or anything when they manage the account).
 */
export async function addCalendarBlock(tx: UserTx, scope: { agencyId: string; subAccountId: string }, input: CalendarBlockInput): Promise<string> {
  const parsed = calendarBlockInput.safeParse(input);
  if (!parsed.success) throw new UserFacingError(parsed.error.issues[0]?.message ?? "Check the blocked time.");
  const d = parsed.data;
  if (d.calendarId) {
    const [cal] = await tx.select({ id: calendars.id }).from(calendars).where(and(eq(calendars.subAccountId, scope.subAccountId), eq(calendars.id, d.calendarId)));
    if (!cal) throw new UserFacingError("Pick a calendar from this account.");
  } else {
    const people = await listHostCandidates(tx, scope.subAccountId);
    if (!people.some((p) => p.userId === d.userId)) {
      // Someone who doesn't manage the account may not see everyone; tell them what they can do instead.
      const [m] = await tx.execute<{ ok: boolean }>(sql`select app.can_manage_sub_account(${scope.subAccountId}::uuid) as ok`);
      throw new UserFacingError(m?.ok ? "Pick someone who works in this account." : OWN_TIME_ONLY);
    }
  }
  try {
    const [row] = await tx
      .insert(calendarBlocks)
      .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, calendarId: d.calendarId ?? null, userId: d.userId ?? null, title: d.title, startsAt: d.startsAt, endsAt: d.endsAt })
      .returning({ id: calendarBlocks.id });
    return row!.id;
  } catch (e) {
    if (isPermissionDenied(e)) {
      throw new UserFacingError(OWN_TIME_ONLY);
    }
    throw e;
  }
}

/** Removes a blocked time; false when there's none with that id the person may remove. */
export async function deleteCalendarBlock(tx: UserTx, subAccountId: string, blockId: string): Promise<boolean> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(blockId)) return false;
  const done = await tx.delete(calendarBlocks).where(and(eq(calendarBlocks.subAccountId, subAccountId), eq(calendarBlocks.id, blockId))).returning({ id: calendarBlocks.id });
  return done.length > 0;
}

/**
 * For booking pages (on the server, withService): blocked times that make the whole calendar busy (`whole`: its own
 * and its one-person host's) and each team member's on round robin and collective calendars (`byMember`, by
 * calendar_members.id). Never throws.
 */
export async function timeBlocks(tx: UserTx, calendarId: string, from: Date, to: Date): Promise<{ whole: Busy[]; byMember: Map<string, Busy[]> }> {
  const rows = await tx
    .execute<{ member_id: string | null; starts_at: string | Date; ends_at: string | Date }>(
      sql`select * from app.calendar_time_blocks(${calendarId}::uuid, ${from.toISOString()}::timestamptz, ${to.toISOString()}::timestamptz)`,
    )
    .catch(() => []);
  const whole: Busy[] = [];
  const byMember = new Map<string, Busy[]>();
  for (const r of rows) {
    const b = { start: new Date(r.starts_at), end: new Date(r.ends_at) };
    if (!r.member_id) whole.push(b);
    else byMember.set(r.member_id, [...(byMember.get(r.member_id) ?? []), b]);
  }
  return { whole, byMember };
}
