import { sql } from "drizzle-orm";
import { check, foreignKey, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, unique, uuid } from "drizzle-orm/pg-core";
import { profiles, subAccounts } from "./tenancy";

const tenantColumns = {
  agencyId: uuid("agency_id").notNull(),
  subAccountId: uuid("sub_account_id").notNull(),
};

/**
 * A workflow: a trigger and a list of steps (validated by the app, see packages/core
 * workflow-schema). Contacts are enrolled by database triggers when the event happens.
 */
export const workflows = pgTable(
  "workflows",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    name: text("name").notNull(),
    status: text("status").notNull().default("draft"),
    trigger: jsonb("trigger").$type<Record<string, unknown>>().notNull().default({}),
    steps: jsonb("steps").$type<Record<string, unknown>[]>().notNull().default([]),
    /** Goals that end a contact's run early: [{ type: "appointment_booked" | "order_paid" | "replied" | "tag_added", tag? }] */
    exitOn: jsonb("exit_on").$type<Record<string, unknown>[]>().notNull().default([]),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "workflows_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    unique("workflows_id_sub_account_key").on(t.id, t.subAccountId),
    check("workflows_status_check", sql`${t.status} in ('draft', 'active', 'paused')`),
    index("workflows_trigger_idx").on(t.subAccountId, t.status),
  ],
);

/** A contact's place in a workflow ("who is on step 3?"). Changed only by the server. */
export const workflowEnrollments = pgTable(
  "workflow_enrollments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    workflowId: uuid("workflow_id").notNull(),
    contactId: uuid("contact_id").notNull(),
    currentStep: integer("current_step").notNull().default(0),
    status: text("status").notNull().default("active"),
    nextRunAt: timestamp("next_run_at", { withTimezone: true }).notNull().defaultNow(),
    lastError: text("last_error"),
    enrolledAt: timestamp("enrolled_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "workflow_enrollments_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    foreignKey({ name: "workflow_enrollments_workflow_fk", columns: [t.workflowId, t.subAccountId], foreignColumns: [workflows.id, workflows.subAccountId] }).onDelete("cascade"),
    check("workflow_enrollments_status_check", sql`${t.status} in ('active', 'completed', 'failed', 'cancelled')`),
    // One live enrollment per contact per workflow.
    uniqueIndex("workflow_enrollments_live_key").on(t.workflowId, t.contactId).where(sql`${t.status} = 'active'`),
    index("workflow_enrollments_due_idx").on(t.nextRunAt).where(sql`${t.status} = 'active'`),
    index("workflow_enrollments_workflow_idx").on(t.workflowId, t.status),
  ],
);

/** What happened at each step (history shown in the app). */
export const workflowEvents = pgTable(
  "workflow_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    workflowId: uuid("workflow_id").notNull(),
    enrollmentId: uuid("enrollment_id").notNull(),
    contactId: uuid("contact_id").notNull(),
    stepIndex: integer("step_index"),
    kind: text("kind").notNull(),
    detail: text("detail"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "workflow_events_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    foreignKey({ name: "workflow_events_workflow_fk", columns: [t.workflowId, t.subAccountId], foreignColumns: [workflows.id, workflows.subAccountId] }).onDelete("cascade"),
    index("workflow_events_workflow_idx").on(t.workflowId, t.createdAt.desc()),
    index("workflow_events_contact_idx").on(t.contactId, t.createdAt.desc()),
  ],
);
