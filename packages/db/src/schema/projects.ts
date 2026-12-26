import { sql } from "drizzle-orm";
import { boolean, check, foreignKey, index, integer, jsonb, pgTable, primaryKey, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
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
    /** The funnel type (template) it was started from: packages/core/src/project-templates.ts FUNNEL_TYPES. */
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
    check("projects_funnel_type_check", sql`${t.funnelType} ~ '^[a-z][a-z0-9_]{1,63}$'`),
    check("projects_status_check", sql`${t.status} in ('onboarding', 'in_progress', 'pending_approval', 'ready_to_launch', 'on_hold', 'launched', 'closed', 'archived')`),
    index("projects_operator_idx").on(t.operatorId),
    // Whether all of a client's projects are archived (app.client_archived, asked by the Client Hub's row-level security).
    index("projects_sub_account_idx").on(t.subAccountId, t.status),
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
    /**
     * From the funnel type's task template (docs/ONBOARDING-REVAMP.md "Task timing and order"): when the task starts,
     * in business days after work starts (onboarding complete), and how many business days it takes. The timeline
     * draws its phase from them.
     */
    startDays: integer("start_days"),
    durationDays: integer("duration_days"),
    /** A task of the same project that must be done first: this one can't be ticked until it is (app.project_task_order). */
    dependsOn: uuid("depends_on"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "project_tasks_depends_on_fk", columns: [t.dependsOn], foreignColumns: [t.id] }).onDelete("set null"),
    check("project_tasks_start_days_check", sql`${t.startDays} is null or ${t.startDays} between 0 and 365`),
    check("project_tasks_duration_days_check", sql`${t.durationDays} is null or ${t.durationDays} between 1 and 365`),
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

/**
 * The client's onboarding intake (replaces the On-Boarding Worksheet in Google Drive): one per client account,
 * filled in by the client on their onboarding page and read by the team. Answers are JSON, shaped by
 * packages/core/src/client-intake.ts. Logins they share are not here: see clientIntakeSecrets.
 */
export const clientIntake = pgTable(
  "client_intake",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    answers: jsonb("answers").$type<Record<string, unknown>>().notNull().default({}),
    status: text("status").notNull().default("not_started"),
    /** Percent of the questions answered (0 to 100), for the team's lists. */
    completion: integer("completion").notNull().default(0),
    submittedAt: timestamp("submitted_at", { withTimezone: true }),
    /**
     * Just submitted: the every-minute tick emails the agency (its address and alert emails) and clears it
     * (app.intake_alert_emails_claim). Set by the trigger app.intake_submitted_alert, which also rings the team's bell.
     */
    alertDue: boolean("alert_due").notNull().default(false),
    updatedBy: uuid("updated_by").references(() => profiles.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "client_intake_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    unique("client_intake_sub_account_key").on(t.subAccountId),
    check("client_intake_status_check", sql`${t.status} in ('not_started', 'in_progress', 'submitted')`),
    check("client_intake_completion_check", sql`${t.completion} between 0 and 100`),
    index("client_intake_alert_due_idx").on(t.subAccountId).where(sql`${t.alertDue}`),
    check("client_intake_answers_check", sql`jsonb_typeof(${t.answers}) = 'object' and pg_column_size(${t.answers}) <= 262144`),
  ],
);

/**
 * Logins the client shares during onboarding (domain registrar, payment gateway), sealed with APP_ENCRYPTION_KEY
 * before they reach the database. The client can save them but never read them back; only agency staff with
 * onboarding.view_secrets can read them (packages/db/migrations/0283_client_intake_fns.sql).
 */
export const clientIntakeSecrets = pgTable(
  "client_intake_secrets",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    kind: text("kind").notNull(),
    encryptedValue: text("encrypted_value").notNull(),
    updatedBy: uuid("updated_by").references(() => profiles.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "client_intake_secrets_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    unique("client_intake_secrets_kind_key").on(t.subAccountId, t.kind),
    check("client_intake_secrets_kind_check", sql`${t.kind} in ('domain_login', 'domain_password', 'gateway_login', 'gateway_password', 'gateway_key_secret')`),
    check("client_intake_secrets_sealed_check", sql`${t.encryptedValue} ~ '^v1\\.' and length(${t.encryptedValue}) <= 4000`),
  ],
);
