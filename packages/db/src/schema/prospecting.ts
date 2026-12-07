import { sql } from "drizzle-orm";
import { check, index, integer, jsonb, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { agencies, profiles } from "./tenancy";

/**
 * Prospecting (docs/PROSPECTING.md; GoHighLevel's prospecting tool): website audits an agency runs on businesses it
 * wants to win as clients. Agency-level (no client account): every member of the agency sees its audits; the person
 * who ran one, or an agency admin who manages the team, can delete it. Rows are only added, never changed.
 */
export const prospectAudits = pgTable(
  "prospect_audits",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    agencyId: uuid("agency_id")
      .notNull()
      .references(() => agencies.id, { onDelete: "cascade" }),
    businessName: text("business_name").notNull(),
    /** The address typed in, and where it ended up after redirects. */
    url: text("url").notNull(),
    finalUrl: text("final_url").notNull(),
    /** 0-100. */
    score: integer("score").notNull(),
    /** The checks and category scores (ProspectAuditResult in @asr/core prospecting). */
    result: jsonb("result").$type<Record<string, unknown>>().notNull(),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("prospect_audits_agency_idx").on(t.agencyId, t.createdAt),
    check("prospect_audits_score_check", sql`${t.score} between 0 and 100`),
    check("prospect_audits_name_check", sql`char_length(${t.businessName}) between 1 and 120`),
    check("prospect_audits_url_check", sql`${t.url} ~ '^https://' and ${t.finalUrl} ~ '^https://' and char_length(${t.url}) <= 2000 and char_length(${t.finalUrl}) <= 2000`),
  ],
);
