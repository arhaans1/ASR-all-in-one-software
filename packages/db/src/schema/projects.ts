import { sql } from "drizzle-orm";
import { boolean, check, foreignKey, index, integer, pgTable, primaryKey, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { profiles, subAccounts } from "./tenancy";

const tenantColumns = {
  agencyId: uuid("agency_id").notNull(),
  subAccountId: uuid("sub_account_id").notNull(),
};

/**
 * A client project (e.g. "build and launch a webinar funnel"): phases of tasks done by the agency
 * team or by the client. The team works on it with the "projects" module; the client sees it and
 * ticks their own tasks with the "onboarding" module.
 */
export const projects = pgTable(
  "projects",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    name: text("name").notNull(),
    /** The template it was started from: VSL, Webinar or CAM (Community Ascension Model). */
    funnelType: text("funnel_type"),
    status: text("status").notNull().default("onboarding"),
    /** The agency team member running it (project manager / "operator"). */
    operatorId: uuid("operator_id").references(() => profiles.id, { onDelete: "set null" }),
    driveFolderUrl: text("drive_folder_url"),
    assetsFolderUrl: text("assets_folder_url"),
    startVideoUrl: text("start_video_url"),
    worksheetUrl: text("worksheet_url"),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "projects_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    unique("projects_id_sub_account_key").on(t.id, t.subAccountId),
    check("projects_funnel_type_check", sql`${t.funnelType} in ('VSL', 'Webinar', 'CAM')`),
    check("projects_status_check", sql`${t.status} in ('onboarding', 'in_progress', 'on_hold', 'launched', 'closed')`),
    index("projects_operator_idx").on(t.operatorId),
  ],
);

/** The team's private notes and links for a project. A separate table so clients never see them. */
export const projectNotes = pgTable(
  "project_notes",
  {
    projectId: uuid("project_id").primaryKey(),
    ...tenantColumns,
    notes: text("notes").notNull().default(""),
    links: text("links").notNull().default(""),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "project_notes_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    foreignKey({ name: "project_notes_project_fk", columns: [t.projectId, t.subAccountId], foreignColumns: [projects.id, projects.subAccountId] }).onDelete("cascade"),
  ],
);

/** A phase (stage) of a project. Its due date can count business days from onboarding or the client's approval. */
export const projectPhases = pgTable(
  "project_phases",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    projectId: uuid("project_id").notNull(),
    name: text("name").notNull(),
    position: integer("position").notNull().default(0),
    dueAfter: text("due_after"),
    dueDays: integer("due_days"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "project_phases_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    foreignKey({ name: "project_phases_project_fk", columns: [t.projectId, t.subAccountId], foreignColumns: [projects.id, projects.subAccountId] }).onDelete("cascade"),
    unique("project_phases_id_project_key").on(t.id, t.projectId),
    check("project_phases_due_check", sql`(${t.dueAfter} is null and ${t.dueDays} is null) or (${t.dueAfter} in ('onboarding', 'approval') and ${t.dueDays} is not null and ${t.dueDays} between 0 and 90)`),
    index("project_phases_project_idx").on(t.projectId),
  ],
);

/** A task in a phase, done by the agency team ("team") or by the client ("client"). */
export const projectTasks = pgTable(
  "project_tasks",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    projectId: uuid("project_id").notNull(),
    phaseId: uuid("phase_id").notNull(),
    name: text("name").notNull(),
    position: integer("position").notNull().default(0),
    owner: text("owner").notNull().default("team"),
    /** Client tasks that must be finished before work starts. */
    isOnboarding: boolean("is_onboarding").notNull().default(false),
    /** The client signing off on delivered work. */
    isApproval: boolean("is_approval").notNull().default(false),
    /** Links a task to its guided step in the client's view. */
    taskKey: text("task_key"),
    done: boolean("done").notNull().default(false),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    completedBy: uuid("completed_by").references(() => profiles.id, { onDelete: "set null" }),
    assigneeId: uuid("assignee_id").references(() => profiles.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "project_tasks_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    foreignKey({ name: "project_tasks_project_fk", columns: [t.projectId, t.subAccountId], foreignColumns: [projects.id, projects.subAccountId] }).onDelete("cascade"),
    foreignKey({ name: "project_tasks_phase_fk", columns: [t.phaseId, t.projectId], foreignColumns: [projectPhases.id, projectPhases.projectId] }).onDelete("cascade"),
    check("project_tasks_owner_check", sql`${t.owner} in ('team', 'client')`),
    index("project_tasks_project_idx").on(t.projectId),
    index("project_tasks_assignee_idx").on(t.assigneeId),
  ],
);


/** When each person last opened a project's updates inbox (decides what counts as unread). */
export const projectUpdateReads = pgTable(
  "project_update_reads",
  {
    ...tenantColumns,
    projectId: uuid("project_id").notNull(),
    userId: uuid("user_id")
      .notNull()
      .references(() => profiles.id, { onDelete: "cascade" }),
    readAt: timestamp("read_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.projectId, t.userId] }),
    foreignKey({ name: "project_update_reads_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    foreignKey({ name: "project_update_reads_project_fk", columns: [t.projectId, t.subAccountId], foreignColumns: [projects.id, projects.subAccountId] }).onDelete("cascade"),
  ],
);
