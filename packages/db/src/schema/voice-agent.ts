import { sql } from "drizzle-orm";
import { check, foreignKey, index, integer, jsonb, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { agencies, profiles, subAccounts } from "./tenancy";

/**
 * A call with the voice Account Manager (docs/VOICE-AGENT.md): a client's (inbound), one it makes (outbound) or the
 * agency's own test (no client account). The browser talks to the voice provider itself; this row says whether the call
 * is allowed and still on, holds its words as they're said, and its summary afterwards. Written only by the
 * app.voice_call_* functions; the agency's team on that client reads it, the client never does.
 */
export const voiceAgentCalls = pgTable(
  "voice_agent_calls",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    agencyId: uuid("agency_id")
      .notNull()
      .references(() => agencies.id, { onDelete: "cascade" }),
    /** Null: a test call. */
    subAccountId: uuid("sub_account_id"),
    /** The person on the call. */
    userId: uuid("user_id").references(() => profiles.id, { onDelete: "set null" }),
    direction: text("direction").notNull(),
    status: text("status").notNull().default("starting"),
    /** What an outbound call is about, and who asked for it. */
    purpose: text("purpose").notNull().default(""),
    requestedBy: uuid("requested_by").references(() => profiles.id, { onDelete: "set null" }),
    alertedAt: timestamp("alerted_at", { withTimezone: true }),
    provider: text("provider"),
    model: text("model"),
    /** Whose key pays: the account's own or the agency's. */
    keySource: text("key_source"),
    providerRef: text("provider_ref"),
    maxSeconds: integer("max_seconds").notNull().default(1200),
    answeredAt: timestamp("answered_at", { withTimezone: true }),
    lastBeatAt: timestamp("last_beat_at", { withTimezone: true }),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    endReason: text("end_reason"),
    durationS: integer("duration_s").notNull().default(0),
    /** The words as they're said: { "00001": { who, text, at } }. */
    /** Calls that run turn by turn on our server: what the agent was told at the start, until the call ends. */
    session: jsonb("session").$type<Record<string, unknown>>(),
    lines: jsonb("lines").$type<Record<string, { who: "agent" | "person"; text: string; at: number }>>().notNull().default({}),
    summaryStatus: text("summary_status").notNull().default("none"),
    summaryError: text("summary_error"),
    summary: text("summary").notNull().default(""),
    actionItems: jsonb("action_items").$type<{ text: string; owner: string | null }[]>().notNull().default([]),
    decisions: jsonb("decisions").$type<string[]>().notNull().default([]),
    attempts: integer("attempts").notNull().default(0),
    nextRunAt: timestamp("next_run_at", { withTimezone: true }),
    claim: uuid("claim"),
    claimedAt: timestamp("claimed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "voice_agent_calls_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    index("voice_agent_calls_agency_idx").on(t.agencyId, t.createdAt.desc()),
    index("voice_agent_calls_sub_account_idx").on(t.subAccountId, t.createdAt.desc()),
    index("voice_agent_calls_user_idx").on(t.userId, t.createdAt.desc()),
    index("voice_agent_calls_live_idx").on(t.createdAt).where(sql`status in ('starting', 'ringing', 'active')`),
    index("voice_agent_calls_due_idx").on(t.nextRunAt).where(sql`summary_status in ('pending', 'processing')`),
    check("voice_agent_calls_direction_check", sql`${t.direction} in ('inbound', 'outbound', 'test') and (${t.direction} = 'test') = (${t.subAccountId} is null)`),
    check("voice_agent_calls_status_check", sql`${t.status} in ('starting', 'ringing', 'active', 'ended', 'missed', 'declined', 'failed')`),
    check("voice_agent_calls_summary_check", sql`${t.summaryStatus} in ('none', 'pending', 'processing', 'ready', 'failed')`),
    check("voice_agent_calls_lengths_check", sql`char_length(${t.purpose}) <= 2000 and jsonb_typeof(${t.lines}) = 'object' and ${t.durationS} >= 0`),
  ],
);
