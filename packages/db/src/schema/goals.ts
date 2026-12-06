import { sql } from "drizzle-orm";
import { bigint, check, date, foreignKey, index, jsonb, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { profiles, subAccounts } from "./tenancy";

/** What a goal's filter can narrow its metric to (each only applies to its own metric). */
export type GoalFilter = { productId?: string; calendarId?: string; pipelineId?: string; formId?: string; webinarId?: string };

/**
 * A target for a client account (docs/GOALS.md), e.g. "₹5,00,000 revenue this month" or "40 calls booked this week".
 * Progress isn't stored: it's counted from the account's own data (orders, appointments, deals, ...) under the
 * viewer's row-level security, for the goal's current period in the account's time zone (@asr/core goals).
 * Anyone with Reporting sees them; admins set them.
 */
export const goals = pgTable(
  "goals",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    agencyId: uuid("agency_id").notNull(),
    subAccountId: uuid("sub_account_id").notNull(),
    name: text("name").notNull(),
    /** One of GOAL_METRICS in @asr/core goals (new_contacts, revenue, appointments_booked, ...). */
    metric: text("metric").notNull(),
    /** A count, or for money metrics an amount in the currency's smallest unit (paise). */
    target: bigint("target", { mode: "number" }).notNull(),
    /** Money metrics only. */
    currency: text("currency").notNull().default("INR"),
    /** "week" | "month" | "quarter" | "year": the current one, repeating. "custom": starts_on to ends_on. */
    period: text("period").notNull().default("month"),
    startsOn: date("starts_on"),
    endsOn: date("ends_on"),
    filter: jsonb("filter").$type<GoalFilter>().notNull().default({}),
    status: text("status").notNull().default("active"),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "goals_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    unique("goals_name_key").on(t.subAccountId, t.name),
    index("goals_sub_account_idx").on(t.subAccountId, t.status),
    check("goals_name_check", sql`length(btrim(${t.name})) between 1 and 120`),
    check(
      "goals_metric_check",
      sql`${t.metric} in ('new_contacts', 'form_submissions', 'appointments_booked', 'appointments_completed', 'orders_paid', 'revenue', 'deals_won', 'deal_value_won', 'webinar_registrations')`,
    ),
    check("goals_target_check", sql`${t.target} > 0 and ${t.target} <= 100000000000`),
    check("goals_currency_check", sql`${t.currency} ~ '^[A-Z]{3}$'`),
    check("goals_period_check", sql`${t.period} in ('week', 'month', 'quarter', 'year', 'custom')`),
    check(
      "goals_dates_check",
      sql`(${t.period} = 'custom' and ${t.startsOn} is not null and ${t.endsOn} is not null and ${t.endsOn} >= ${t.startsOn} and ${t.endsOn} - ${t.startsOn} <= 3660) or (${t.period} <> 'custom' and ${t.startsOn} is null and ${t.endsOn} is null)`,
    ),
    check("goals_filter_check", sql`jsonb_typeof(${t.filter}) = 'object' and pg_column_size(${t.filter}) <= 2048`),
    check("goals_status_check", sql`${t.status} in ('active', 'archived')`),
  ],
);
