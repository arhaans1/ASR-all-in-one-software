import { sql } from "drizzle-orm";
import { boolean, check, foreignKey, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { mediaAssets } from "./ai-gen";
import { agencies, profiles, subAccounts } from "./tenancy";

/**
 * The AI brain (docs/AI-BRAIN.md): one training store, one set of voice keys and one action log for the voice Account
 * Manager (trained by the agency) and the Assistant (trained by each client account).
 */

/** Which agencies each product is on for, set by super admins. No row: off. */
export const aiAgentAgencyAccess = pgTable("ai_agent_agency_access", {
  agencyId: uuid("agency_id")
    .primaryKey()
    .references(() => agencies.id, { onDelete: "cascade" }),
  voice: boolean("voice").notNull().default(false),
  assistant: boolean("assistant").notNull().default(false),
  updatedBy: uuid("updated_by").references(() => profiles.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Client accounts their agency turned each product on for; counts only while the agency has it. No row: off. */
export const aiAgentAccountAccess = pgTable(
  "ai_agent_account_access",
  {
    subAccountId: uuid("sub_account_id").primaryKey(),
    agencyId: uuid("agency_id").notNull(),
    voice: boolean("voice").notNull().default(false),
    assistant: boolean("assistant").notNull().default(false),
    updatedBy: uuid("updated_by").references(() => profiles.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "ai_agent_account_access_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    index("ai_agent_account_access_agency_idx").on(t.agencyId),
  ],
);

/** What the agent is trained on. sub_account_id null: the agency's Account Manager; set: that client account's Assistant. */
export const aiBrains = pgTable(
  "ai_brains",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    agencyId: uuid("agency_id")
      .notNull()
      .references(() => agencies.id, { onDelete: "cascade" }),
    subAccountId: uuid("sub_account_id"),
    /** What people see in the call list or the chat ("Account Manager"); empty: the default. */
    displayName: text("display_name").notNull().default(""),
    avatarUrl: text("avatar_url").notNull().default(""),
    /** The name it uses for itself. */
    personaName: text("persona_name").notNull().default(""),
    /** hinglish | hindi | english */
    language: text("language").notNull().default("hinglish"),
    greeting: text("greeting").notNull().default(""),
    /** Voice: what the person reads before the call and hears first ("This call is with our virtual assistant and is recorded"). Empty: only the recording notice. */
    callNotice: text("call_notice").notNull().default(""),
    speakingStyle: text("speaking_style").notNull().default(""),
    naturalTips: text("natural_tips").notNull().default(""),
    culture: text("culture").notNull().default(""),
    brandVoice: text("brand_voice").notNull().default(""),
    businessInfo: text("business_info").notNull().default(""),
    offers: text("offers").notNull().default(""),
    dos: text("dos").notNull().default(""),
    donts: text("donts").notNull().default(""),
    phrases: text("phrases").notNull().default(""),
    /** [{ q, a }] */
    faqs: jsonb("faqs").$type<{ q: string; a: string }[]>().notNull().default([]),
    /** Voice calls end after this long. */
    maxCallMinutes: integer("max_call_minutes").notNull().default(20),
    /** Minutes one client may use in a calendar month; null: no limit. */
    monthlyMinutes: integer("monthly_minutes"),
    updatedBy: uuid("updated_by").references(() => profiles.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "ai_brains_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    uniqueIndex("ai_brains_agency_key").on(t.agencyId).where(sql`sub_account_id is null`),
    uniqueIndex("ai_brains_sub_account_key").on(t.subAccountId).where(sql`sub_account_id is not null`),
    check("ai_brains_language_check", sql`${t.language} in ('hinglish', 'hindi', 'english')`),
    check("ai_brains_minutes_check", sql`${t.maxCallMinutes} between 1 and 60 and (${t.monthlyMinutes} is null or ${t.monthlyMinutes} between 0 and 100000)`),
    check("ai_brains_avatar_check", sql`${t.avatarUrl} = '' or ${t.avatarUrl} ~ '^https://'`),
    check(
      "ai_brains_lengths_check",
      sql`char_length(${t.displayName}) <= 60 and char_length(${t.personaName}) <= 60 and char_length(${t.greeting}) <= 500 and char_length(${t.callNotice}) <= 300 and char_length(${t.avatarUrl}) <= 2000 and greatest(char_length(${t.speakingStyle}), char_length(${t.naturalTips}), char_length(${t.culture}), char_length(${t.brandVoice}), char_length(${t.dos}), char_length(${t.donts}), char_length(${t.phrases})) <= 4000 and greatest(char_length(${t.businessInfo}), char_length(${t.offers})) <= 20000 and jsonb_typeof(${t.faqs}) = 'array' and pg_column_size(${t.faqs}) <= 200000`,
    ),
  ],
);

/** Documents a brain can look things up in: the text of a Library file, or text typed in. */
export const aiBrainDocuments = pgTable(
  "ai_brain_documents",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    brainId: uuid("brain_id")
      .notNull()
      .references(() => aiBrains.id, { onDelete: "cascade" }),
    agencyId: uuid("agency_id")
      .notNull()
      .references(() => agencies.id, { onDelete: "cascade" }),
    subAccountId: uuid("sub_account_id"),
    title: text("title").notNull(),
    content: text("content").notNull(),
    /** The Library file it came from; the text stays when that file goes. */
    mediaAssetId: uuid("media_asset_id").references(() => mediaAssets.id, { onDelete: "set null" }),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "ai_brain_documents_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    index("ai_brain_documents_brain_idx").on(t.brainId, t.createdAt),
    index("ai_brain_documents_sub_account_idx").on(t.subAccountId),
    index("ai_brain_documents_agency_idx").on(t.agencyId),
    index("ai_brain_documents_media_idx").on(t.mediaAssetId),
    check("ai_brain_documents_lengths_check", sql`char_length(${t.title}) between 1 and 200 and char_length(${t.content}) between 1 and 100000`),
  ],
);

/**
 * Voice AI keys (sealed like the other AI keys; encrypted_key can't be selected). sub_account_id null: the agency's; set:
 * a client account's own, used before its agency's. One is in use at a time per agency or account.
 */
export const aiVoiceKeys = pgTable(
  "ai_voice_keys",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    agencyId: uuid("agency_id")
      .notNull()
      .references(() => agencies.id, { onDelete: "cascade" }),
    subAccountId: uuid("sub_account_id"),
    /** sarvam | elevenlabs | gemini | openai | xai (VOICE_PROVIDERS in packages/core/src/ai-brain-client.ts) */
    provider: text("provider").notNull(),
    encryptedKey: text("encrypted_key").notNull(),
    keyHint: text("key_hint").notNull().default(""),
    model: text("model").notNull().default(""),
    voice: text("voice").notNull().default(""),
    /** Who thinks: empty for the voice provider itself, else one of the owner's own AI connections (anthropic, openai…), and its model. */
    mind: text("mind").notNull().default(""),
    mindModel: text("mind_model").notNull().default(""),
    /** What the adapter keeps about the account there, like the id of the ElevenLabs agent it made. */
    providerRef: jsonb("provider_ref").$type<Record<string, unknown>>().notNull().default({}),
    /** The owner's own key from AI settings (agency_ai_keys or ai_credentials), followed when it's replaced or removed there. */
    savedKey: boolean("saved_key").notNull().default(false),
    inUse: boolean("in_use").notNull().default(false),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "ai_voice_keys_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    uniqueIndex("ai_voice_keys_agency_provider_key").on(t.agencyId, t.provider).where(sql`sub_account_id is null`),
    uniqueIndex("ai_voice_keys_sub_account_provider_key").on(t.subAccountId, t.provider).where(sql`sub_account_id is not null`),
    uniqueIndex("ai_voice_keys_agency_in_use_key").on(t.agencyId).where(sql`sub_account_id is null and in_use`),
    uniqueIndex("ai_voice_keys_sub_account_in_use_key").on(t.subAccountId).where(sql`sub_account_id is not null and in_use`),
    check("ai_voice_keys_provider_check", sql`${t.provider} ~ '^[a-z][a-z0-9_]{1,30}$'`),
    check("ai_voice_keys_sealed_check", sql`${t.encryptedKey} ~ '^v1\\.'`),
    check("ai_voice_keys_lengths_check", sql`char_length(${t.keyHint}) <= 8 and char_length(${t.model}) <= 100 and char_length(${t.voice}) <= 100`),
  ],
);

/** Every action an agent took, written once by the server. Voice: the agency reads it; the Assistant's: the client too. */
export const aiAgentActions = pgTable(
  "ai_agent_actions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    agencyId: uuid("agency_id").notNull(),
    subAccountId: uuid("sub_account_id").notNull(),
    /** voice | assistant | autopilot */
    product: text("product").notNull(),
    /** The call, chat or conversation it happened in. */
    sourceId: uuid("source_id"),
    /** Who it was talking to, or acting as. */
    userId: uuid("user_id").references(() => profiles.id, { onDelete: "set null" }),
    tool: text("tool").notNull(),
    /** One line for people: 'Booked "Strategy review" on 5 Jan, 4:00 pm'. */
    summary: text("summary").notNull().default(""),
    args: jsonb("args").$type<Record<string, unknown>>().notNull().default({}),
    ok: boolean("ok").notNull().default(true),
    error: text("error"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "ai_agent_actions_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    index("ai_agent_actions_sub_account_idx").on(t.subAccountId, t.createdAt.desc()),
    index("ai_agent_actions_agency_idx").on(t.agencyId, t.createdAt.desc()),
    index("ai_agent_actions_source_idx").on(t.sourceId),
    check("ai_agent_actions_product_check", sql`${t.product} in ('voice', 'assistant', 'autopilot')`),
    check("ai_agent_actions_lengths_check", sql`char_length(${t.tool}) between 1 and 80 and char_length(${t.summary}) <= 500 and char_length(${t.error}) <= 500 and pg_column_size(${t.args}) <= 20000`),
  ],
);
