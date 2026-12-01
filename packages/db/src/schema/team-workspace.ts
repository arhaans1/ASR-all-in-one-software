import { sql } from "drizzle-orm";
import { check, date, foreignKey, index, integer, pgTable, primaryKey, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { projectTasks } from "./projects";
import { agencies, profiles, subAccounts } from "./tenancy";

/**
 * The agency team's own workspace (ported from the old project-management app): a personal task
 * board per team member, a team-only chat thread per client account, and quick notes per client.
 * Clients never see any of it.
 */

/** A task on one team member's board. Anyone in the agency can hand a task to a colleague; only the
 * board's owner and the agency owners see what's on a board. */
export const teamTasks = pgTable(
  "team_tasks",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    agencyId: uuid("agency_id")
      .notNull()
      .references(() => agencies.id, { onDelete: "cascade" }),
    /** The client account it's about (optional). */
    subAccountId: uuid("sub_account_id"),
    boardUserId: uuid("board_user_id")
      .notNull()
      .references(() => profiles.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    notes: text("notes").notNull().default(""),
    status: text("status").notNull().default("todo"),
    position: integer("position").notNull().default(0),
    dueOn: date("due_on"),
    /** A project task it came from (optional). */
    projectTaskId: uuid("project_task_id").references(() => projectTasks.id, { onDelete: "set null" }),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "team_tasks_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    check("team_tasks_status_check", sql`${t.status} in ('todo', 'doing', 'done')`),
    index("team_tasks_board_idx").on(t.agencyId, t.boardUserId, t.status, t.position),
  ],
);

/** The team's internal chat about a client account (team-only). */
export const teamChatMessages = pgTable(
  "team_chat_messages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    agencyId: uuid("agency_id").notNull(),
    subAccountId: uuid("sub_account_id").notNull(),
    authorUserId: uuid("author_user_id").references(() => profiles.id, { onDelete: "set null" }),
    body: text("body").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "team_chat_messages_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    check("team_chat_messages_body_check", sql`length(${t.body}) between 1 and 5000`),
    index("team_chat_messages_thread_idx").on(t.subAccountId, t.createdAt),
  ],
);

/** When each person last read a client's team chat (for unread counts). */
export const teamChatReads = pgTable(
  "team_chat_reads",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => profiles.id, { onDelete: "cascade" }),
    subAccountId: uuid("sub_account_id")
      .notNull()
      .references(() => subAccounts.id, { onDelete: "cascade" }),
    lastReadAt: timestamp("last_read_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.subAccountId] })],
);

/** The team's quick notes about a client account (a shared notepad; team-only). */
export const teamNotes = pgTable(
  "team_notes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    agencyId: uuid("agency_id").notNull(),
    subAccountId: uuid("sub_account_id").notNull(),
    title: text("title").notNull().default("Untitled note"),
    content: text("content").notNull().default(""),
    updatedBy: uuid("updated_by").references(() => profiles.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "team_notes_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    index("team_notes_sub_account_idx").on(t.subAccountId, t.updatedAt.desc()),
  ],
);
