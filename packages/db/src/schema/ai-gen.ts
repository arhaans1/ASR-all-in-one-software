import { sql } from "drizzle-orm";
import { check, foreignKey, index, integer, jsonb, numeric, pgTable, primaryKey, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { agencies, profiles, subAccounts } from "./tenancy";

/**
 * AI generators (docs/AI-GENERATORS.md). Provider keys live per agency (client accounts use their
 * agency's keys), encrypted by the app like ai_credentials; the encrypted column is never readable
 * through the API roles. Usage is logged per call with its real cost from a versioned price book,
 * and each client account can have a monthly cap (warn at 80%, stop at 100%).
 */
export const agencyAiKeys = pgTable(
  "agency_ai_keys",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    agencyId: uuid("agency_id")
      .notNull()
      .references(() => agencies.id, { onDelete: "cascade" }),
    provider: text("provider").notNull(),
    encryptedKey: text("encrypted_key").notNull(),
    keyHint: text("key_hint").notNull(),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique("agency_ai_keys_provider_key").on(t.agencyId, t.provider), check("agency_ai_keys_provider_check", sql`${t.provider} in ('anthropic', 'openai', 'xai', 'openrouter')`)],
);

/** Which provider and model each job type uses (no row: the default in @asr/core ai-gen). */
export const agencyAiRouting = pgTable(
  "agency_ai_routing",
  {
    agencyId: uuid("agency_id")
      .notNull()
      .references(() => agencies.id, { onDelete: "cascade" }),
    jobType: text("job_type").notNull(),
    provider: text("provider").notNull(),
    model: text("model").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.agencyId, t.jobType] }),
    check("agency_ai_routing_job_check", sql`${t.jobType} in ('copy', 'page_build', 'image', 'vision_qa')`),
    check("agency_ai_routing_provider_check", sql`${t.provider} in ('anthropic', 'openai', 'xai', 'openrouter')`),
  ],
);

/**
 * Prices per model, versioned (a change adds a version; old usage keeps the price it was charged
 * at). agency_id null: the platform's rates; an agency row overrides them for that agency.
 */
export const aiPriceBook = pgTable(
  "ai_price_book",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    agencyId: uuid("agency_id").references(() => agencies.id, { onDelete: "cascade" }),
    provider: text("provider").notNull(),
    model: text("model").notNull(),
    version: integer("version").notNull().default(1),
    /** USD per million tokens. */
    inputPerMtok: numeric("input_per_mtok", { precision: 12, scale: 6 }).notNull().default("0"),
    outputPerMtok: numeric("output_per_mtok", { precision: 12, scale: 6 }).notNull().default("0"),
    cacheReadPerMtok: numeric("cache_read_per_mtok", { precision: 12, scale: 6 }).notNull().default("0"),
    cacheWritePerMtok: numeric("cache_write_per_mtok", { precision: 12, scale: 6 }).notNull().default("0"),
    /** USD per image by quality, e.g. { "low": 0.02, "medium": 0.04, "high": 0.08 }. */
    perImage: jsonb("per_image").$type<Record<string, number>>().notNull().default({}),
    /** Batch API discount (0.5 = half price). */
    batchMultiplier: numeric("batch_multiplier", { precision: 6, scale: 4 }).notNull().default("1"),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique("ai_price_book_version_key").on(t.agencyId, t.provider, t.model, t.version).nullsNotDistinct(), index("ai_price_book_model_idx").on(t.provider, t.model)],
);

/** One AI call: tokens, images and what it cost (computed in the database from the price book). */
export const aiUsageEvents = pgTable(
  "ai_usage_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    agencyId: uuid("agency_id").notNull(),
    subAccountId: uuid("sub_account_id").notNull(),
    jobId: uuid("job_id"),
    projectId: uuid("project_id"),
    userId: uuid("user_id").references(() => profiles.id, { onDelete: "set null" }),
    jobType: text("job_type").notNull(),
    provider: text("provider").notNull(),
    model: text("model").notNull(),
    inputTokens: integer("input_tokens").notNull().default(0),
    outputTokens: integer("output_tokens").notNull().default(0),
    cacheReadTokens: integer("cache_read_tokens").notNull().default(0),
    cacheWriteTokens: integer("cache_write_tokens").notNull().default(0),
    imageCount: integer("image_count").notNull().default(0),
    quality: text("quality"),
    batch: integer("batch").notNull().default(0),
    costUsd: numeric("cost_usd", { precision: 12, scale: 6 }).notNull(),
    priceId: uuid("price_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "ai_usage_events_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    index("ai_usage_events_sub_account_idx").on(t.subAccountId, t.createdAt.desc()),
    index("ai_usage_events_agency_idx").on(t.agencyId, t.createdAt.desc()),
  ],
);

/** A client account's monthly AI budget (USD). Warned once a month at 80%; new jobs stop at 100%. */
export const aiBudgets = pgTable(
  "ai_budgets",
  {
    agencyId: uuid("agency_id").notNull(),
    subAccountId: uuid("sub_account_id").primaryKey(),
    /** null: no cap. */
    monthlyCapUsd: numeric("monthly_cap_usd", { precision: 12, scale: 2 }),
    /** "YYYY-MM" of the last 80% warning (so it's sent once a month). */
    warnedMonth: text("warned_month"),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "ai_budgets_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    check("ai_budgets_cap_check", sql`${t.monthlyCapUsd} is null or ${t.monthlyCapUsd} >= 0`),
  ],
);
