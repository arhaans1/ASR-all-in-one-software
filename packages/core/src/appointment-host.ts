import { sql, type SQL } from "drizzle-orm";

/**
 * SQL for who a booking is with (docs/CALENDARS.md "Who a booking is with"), given the query's names for `appointments` and
 * `calendars`. Only round robin bookings save a person (`assigned_user_id`); on other calendars it's the calendar's host,
 * like the Google / Outlook sync and the messages. A round robin booking nobody has is null: no one.
 */
export function appointmentHost(appointment: "appointments" | "a" | "r", calendar: "calendars" | "c"): SQL<string | null> {
  const a = sql.raw(appointment);
  const c = sql.raw(calendar);
  return sql<string | null>`(case when ${c}.kind = 'round_robin' then ${a}.assigned_user_id else coalesce(${a}.assigned_user_id, ${c}.owner_user_id) end)`;
}
