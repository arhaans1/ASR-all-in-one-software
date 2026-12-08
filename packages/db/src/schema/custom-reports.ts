import { sql } from "drizzle-orm";
import { check, foreignKey, index, jsonb, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { profiles, subAccounts } from "./tenancy";

/**
 * A saved custom report for a client account (docs/REPORTING.md "Custom reports"; GoHighLevel's custom reports): what to
 * count (contacts, deals, appointments or payments), how to group it, the chart and the date range. Only the
 * definition is stored (`customReportSchema` in @asr/core custom-reports); the numbers are counted from the account's
 * own data as the viewer (row-level security). Everyone with Reporting sees them and makes their own; the person who
 * made one, or an admin of the account, changes or deletes it.
 */
export const customReports = pgTable(
  "custom_reports",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    agencyId: uuid("agency_id").notNull(),
    subAccountId: uuid("sub_account_id").notNull(),
    name: text("name").notNull(),
    definition: jsonb("definition").$type<Record<string, unknown>>().notNull(),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "custom_reports_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    index("custom_reports_sub_account_idx").on(t.subAccountId, t.createdAt),
    check("custom_reports_name_check", sql`length(btrim(${t.name})) between 1 and 120`),
    check("custom_reports_definition_check", sql`jsonb_typeof(${t.definition}) = 'object' and ${t.definition} ? 'source' and pg_column_size(${t.definition}) <= 4096`),
  ],
);
