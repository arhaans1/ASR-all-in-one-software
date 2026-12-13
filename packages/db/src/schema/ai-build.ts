import { sql } from "drizzle-orm";
import { check, foreignKey, index, integer, jsonb, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { profiles, subAccounts } from "./tenancy";

const tenantColumns = {
  agencyId: uuid("agency_id").notNull(),
  subAccountId: uuid("sub_account_id").notNull(),
};

/**
 * Build with AI (docs/AI-BUILDER.md): one chat that builds a funnel, a website or one page with the account's own AI
 * connection. The target is set once the first funnel or page exists. Readable and writable by people with the Funnels
 * module (like page writing with AI); the tools the chat calls check their own permissions (funnels: admins).
 */
export const aiBuildSessions = pgTable(
  "ai_build_sessions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    title: text("title").notNull().default("New build"),
    /** funnel | website | page; null until the chat created or was pointed at something. */
    targetKind: text("target_kind"),
    targetId: uuid("target_id"),
    /** html: whole custom HTML pages (the default); blocks: pages built from the editor's sections. */
    mode: text("mode").notNull().default("html"),
    provider: text("provider"),
    model: text("model"),
    /** idle | running | error */
    status: text("status").notNull().default("idle"),
    lastError: text("last_error"),
    /** The newest checkpoint's number (v1, v2…); 0 before the first change. */
    version: integer("version").notNull().default(0),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "ai_build_sessions_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    unique("ai_build_sessions_id_sub_account_key").on(t.id, t.subAccountId),
    index("ai_build_sessions_sub_account_idx").on(t.subAccountId, t.updatedAt.desc()),
    index("ai_build_sessions_target_idx").on(t.subAccountId, t.targetId),
    check("ai_build_sessions_target_kind_check", sql`${t.targetKind} is null or ${t.targetKind} in ('funnel', 'website', 'page')`),
    check("ai_build_sessions_mode_check", sql`${t.mode} in ('html', 'blocks')`),
    check("ai_build_sessions_status_check", sql`${t.status} in ('idle', 'running', 'error')`),
    check("ai_build_sessions_title_check", sql`char_length(${t.title}) between 1 and 120`),
  ],
);

/**
 * The chat thread: the person's messages, the model's answers (text and tool calls) and the tool results, in order
 * (seq). `content` is provider-neutral: { text?, toolCalls?: [{ id, name, args }], toolResults?: [{ id, name, result,
 * isError }], selection?, attachments? }.
 */
export const aiBuildMessages = pgTable(
  "ai_build_messages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    sessionId: uuid("session_id").notNull(),
    /** The person's message number this belongs to (1, 2…). */
    turn: integer("turn").notNull(),
    seq: integer("seq").notNull(),
    /** user | assistant | tool */
    role: text("role").notNull(),
    content: jsonb("content").$type<Record<string, unknown>>().notNull(),
    inputTokens: integer("input_tokens").notNull().default(0),
    outputTokens: integer("output_tokens").notNull().default(0),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "ai_build_messages_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    foreignKey({ name: "ai_build_messages_session_fk", columns: [t.sessionId, t.subAccountId], foreignColumns: [aiBuildSessions.id, aiBuildSessions.subAccountId] }).onDelete("cascade"),
    unique("ai_build_messages_seq_key").on(t.sessionId, t.seq),
    index("ai_build_messages_sub_account_idx").on(t.subAccountId),
    check("ai_build_messages_role_check", sql`${t.role} in ('user', 'assistant', 'tool')`),
  ],
);

/**
 * Version history of a build: after each turn that changed something, the drafts of every page the session touched
 * (and, for v0, how they were before the first change) and the records it created. Restoring saves those drafts back.
 * `pages`: [{ pageId, title, slug, content, pageVersionId? }]; `assets`: [{ kind, id, name }] created in this turn.
 */
export const aiBuildCheckpoints = pgTable(
  "ai_build_checkpoints",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    sessionId: uuid("session_id").notNull(),
    turn: integer("turn").notNull(),
    version: integer("version").notNull(),
    summary: text("summary").notNull().default(""),
    pages: jsonb("pages").$type<Record<string, unknown>[]>().notNull().default([]),
    assets: jsonb("assets").$type<Record<string, unknown>[]>().notNull().default([]),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "ai_build_checkpoints_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    foreignKey({ name: "ai_build_checkpoints_session_fk", columns: [t.sessionId, t.subAccountId], foreignColumns: [aiBuildSessions.id, aiBuildSessions.subAccountId] }).onDelete("cascade"),
    unique("ai_build_checkpoints_version_key").on(t.sessionId, t.version),
    index("ai_build_checkpoints_sub_account_idx").on(t.subAccountId),
  ],
);
