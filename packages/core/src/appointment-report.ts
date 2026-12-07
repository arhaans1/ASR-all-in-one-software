import type { UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { z } from "zod";
import type { ReportDays } from "./reports";

/**
 * The appointment report (docs/REPORTING.md "Appointments"): a client account's bookings over the last 7, 30 or 90
 * days by what happened to them (upcoming, not marked yet, showed, no-show, cancelled), grouped by calendar, team
 * member or where they were booked from. Read-only, as the signed-in person (RLS): without the Calendars module there
 * is nothing to count. Unpaid holds of paid bookings ("pending_payment") aren't bookings yet and aren't counted.
 */

export const APPOINTMENT_DATES = { scheduled: "Appointment date", booked: "Date booked" } as const;
export type AppointmentDate = keyof typeof APPOINTMENT_DATES;
export const APPOINTMENT_GROUPS = { calendar: "Calendar", user: "Team member", source: "Booked from" } as const;
export type AppointmentGroup = keyof typeof APPOINTMENT_GROUPS;

export const appointmentDate = (v: unknown): AppointmentDate => z.enum(["scheduled", "booked"]).catch("scheduled").parse(v);
export const appointmentGroup = (v: unknown): AppointmentGroup => z.enum(["calendar", "user", "source"]).catch("calendar").parse(v);

export type AppointmentCounts = {
  total: number;
  /** Still booked, starting later. */
  upcoming: number;
  /** Still "booked" though the time has passed: nobody marked it showed or no-show. */
  unmarked: number;
  /** Marked completed (the person came). */
  showed: number;
  noShow: number;
  cancelled: number;
};
export type AppointmentRow = AppointmentCounts & { label: string };
export type AppointmentReport = { days: ReportDays; date: AppointmentDate; group: AppointmentGroup; rows: AppointmentRow[]; totals: AppointmentCounts };

/** Showed ÷ (showed + no-show): of the bookings marked either way, how many came. Null when none are marked. */
export const showRate = (c: AppointmentCounts) => (c.showed + c.noShow ? c.showed / (c.showed + c.noShow) : null);
/** Cancelled ÷ all bookings. Null when there are none. */
export const cancelRate = (c: AppointmentCounts) => (c.total ? c.cancelled / c.total : null);

export const NOT_ASSIGNED = "(not assigned)";
const SOURCE_LABELS: Record<string, string> = { "booking page": "Booking page", team: "Booked by the team" };
const n = (v: unknown) => Number(v ?? 0);

export async function appointmentReport(
  tx: UserTx,
  subAccountId: string,
  days: ReportDays,
  opts: { date?: AppointmentDate; group?: AppointmentGroup } = {},
): Promise<AppointmentReport> {
  const date = opts.date ?? "scheduled";
  const group = opts.group ?? "calendar";
  const tz = sql`coalesce((select nullif(timezone, '') from sub_accounts where id = ${subAccountId}), 'Asia/Kolkata')`;
  const today = sql`(now() at time zone ${tz})::date`;
  const since = sql`((${today} - (${days} - 1))::timestamp at time zone ${tz})`;
  const until = sql`((${today} + 1)::timestamp at time zone ${tz})`;
  // Appointment date: bookings whose time falls in the range (up to the end of today). Date booked: bookings made in it.
  const inRange = date === "scheduled" ? sql`a.starts_at >= ${since} and a.starts_at < ${until}` : sql`a.created_at >= ${since}`;
  const key =
    group === "calendar"
      ? sql`c.id::text`
      : group === "user"
        ? sql`coalesce(a.assigned_user_id::text, '')`
        : sql`a.source`;
  const label =
    group === "calendar"
      ? sql`min(c.name)`
      : group === "user"
        ? sql`coalesce(min(nullif(btrim(p.full_name), '')), min(p.email), ${NOT_ASSIGNED})`
        : sql`min(a.source)`;
  const rows = await tx.execute<Record<string, unknown>>(sql`
    select ${label} as label, count(*) as total,
      count(*) filter (where a.status = 'booked' and a.starts_at >= now()) as upcoming,
      count(*) filter (where a.status = 'booked' and a.starts_at < now()) as unmarked,
      count(*) filter (where a.status = 'completed') as showed,
      count(*) filter (where a.status = 'no_show') as no_show,
      count(*) filter (where a.status = 'cancelled') as cancelled
    from appointments a
    join calendars c on c.id = a.calendar_id and c.sub_account_id = a.sub_account_id
    left join profiles p on p.id = a.assigned_user_id
    where a.sub_account_id = ${subAccountId} and a.status <> 'pending_payment' and ${inRange}
    group by ${key}
    order by count(*) desc, 1`);
  const list: AppointmentRow[] = rows.map((r) => ({
    label: group === "source" ? (SOURCE_LABELS[String(r.label)] ?? String(r.label)) : String(r.label),
    total: n(r.total),
    upcoming: n(r.upcoming),
    unmarked: n(r.unmarked),
    showed: n(r.showed),
    noShow: n(r.no_show),
    cancelled: n(r.cancelled),
  }));
  const totals = list.reduce<AppointmentCounts>(
    (t, r) => ({ total: t.total + r.total, upcoming: t.upcoming + r.upcoming, unmarked: t.unmarked + r.unmarked, showed: t.showed + r.showed, noShow: t.noShow + r.noShow, cancelled: t.cancelled + r.cancelled }),
    { total: 0, upcoming: 0, unmarked: 0, showed: 0, noShow: 0, cancelled: 0 },
  );
  return { days, date, group, rows: list, totals };
}

/** The report as table rows for a CSV (one row per group); the route escapes the cells. */
export function appointmentTable(r: AppointmentReport): (string | number)[][] {
  const pct = (v: number | null) => (v == null ? "" : Math.round(v * 1000) / 10);
  return [
    [APPOINTMENT_GROUPS[r.group], "Appointments", "Upcoming", "Not marked", "Showed", "No-show", "Cancelled", "Show rate %", "Cancel rate %"],
    ...r.rows.map((x) => [x.label, x.total, x.upcoming, x.unmarked, x.showed, x.noShow, x.cancelled, pct(showRate(x)), pct(cancelRate(x))]),
  ];
}
