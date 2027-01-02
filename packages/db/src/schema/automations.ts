import { sql } from "drizzle-orm";
import { boolean, check, date, foreignKey, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, unique, uuid } from "drizzle-orm/pg-core";
import { contacts } from "./crm";
import { profiles, subAccounts } from "./tenancy";

const tenantColumns = {
  agencyId: uuid("agency_id").notNull(),
  subAccountId: uuid("sub_account_id").notNull(),
};

/**
 * Folders on the Automations page (GHL's workflow folders): they nest (a folder's parent is another folder in the same
 * account, null at the top). Names are unique among siblings, case ignored. The database refuses a folder inside itself.
 */
export const workflowFolders = pgTable(
  "workflow_folders",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    parentId: uuid("parent_id"),
    name: text("name").notNull(),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "workflow_folders_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    unique("workflow_folders_id_sub_account_key").on(t.id, t.subAccountId),
    foreignKey({ name: "workflow_folders_parent_fk", columns: [t.parentId, t.subAccountId], foreignColumns: [t.id, t.subAccountId] }),
    check("workflow_folders_name_check", sql`char_length(${t.name}) between 1 and 40 and ${t.name} = btrim(${t.name})`),
    check("workflow_folders_parent_check", sql`${t.parentId} is null or ${t.parentId} <> ${t.id}`),
    uniqueIndex("workflow_folders_name_key").on(t.subAccountId, sql`coalesce(${t.parentId}, '00000000-0000-0000-0000-000000000000'::uuid)`, sql`lower(${t.name})`),
  ],
);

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
    /** Date reminders: the local date this workflow last looked for matching contacts (once a day). */
    dateCheckedOn: date("date_checked_on"),
    /** Goals that end a contact's run early: [{ type: "appointment_booked" | "order_paid" | "replied" | "tag_added", tag? }] */
    exitOn: jsonb("exit_on").$type<Record<string, unknown>[]>().notNull().default([]),
    /** "Inbound webhook" trigger: the secret part of this workflow's own URL (/api/hooks/workflows/<key>). */
    inboundKey: text("inbound_key"),
    /** The last request the webhook received (its fields, for building the steps) and when. */
    inboundSample: jsonb("inbound_sample").$type<Record<string, string>>(),
    inboundAt: timestamp("inbound_at", { withTimezone: true }),
    /**
     * The name of its folder (null: none), kept in step with folder_id by the database. Copies made elsewhere (templates,
     * funnels) carry only this name: a copy lands in the top-level folder of that name, made if the account has none.
     */
    folder: text("folder"),
    /** The folder it's listed in on the Automations page (null: none). */
    folderId: uuid("folder_id"),
    /** "Allow re-entry": false = a contact who went through it once (any outcome) isn't started again. */
    allowReentry: boolean("allow_reentry").notNull().default(true),
    /**
     * "Time window": its email and WhatsApp steps only send on these days between from and to (HH:MM, to may be 24:00) in
     * the client account's time zone; a message step reached outside it waits until it opens. Null: any time.
     */
    sendWindow: jsonb("send_window").$type<{ days: string[]; from: string; to: string }>(),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "workflows_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    unique("workflows_id_sub_account_key").on(t.id, t.subAccountId),
    check("workflows_status_check", sql`${t.status} in ('draft', 'active', 'paused')`),
    check("workflows_folder_check", sql`${t.folder} is null or char_length(${t.folder}) between 1 and 40`),
    index("workflows_trigger_idx").on(t.subAccountId, t.status),
    foreignKey({ name: "workflows_folder_fk", columns: [t.folderId, t.subAccountId], foreignColumns: [workflowFolders.id, workflowFolders.subAccountId] }),
    index("workflows_folder_idx").on(t.subAccountId, t.folderId),
    unique("workflows_inbound_key_key").on(t.inboundKey),
  ],
);

/**
 * Version history (docs/AUTOMATIONS-MCP.md "Version history"): each save that changes a workflow's name, trigger, steps
 * or goals keeps what it was before. Written only by the database (the workflows trigger), newest 50 per workflow.
 */
export const workflowVersions = pgTable(
  "workflow_versions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    workflowId: uuid("workflow_id").notNull(),
    name: text("name").notNull(),
    trigger: jsonb("trigger").$type<Record<string, unknown>>().notNull(),
    steps: jsonb("steps").$type<Record<string, unknown>[]>().notNull(),
    exitOn: jsonb("exit_on").$type<Record<string, unknown>[]>().notNull(),
    /** Who saved the change that replaced this version (null: the system, a template push, or a removed person). */
    replacedBy: uuid("replaced_by").references(() => profiles.id, { onDelete: "set null" }),
    /** When this version was replaced (the save that came after it). */
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    /** When this version had been saved (the workflow's updated_at at the time). */
    savedAt: timestamp("saved_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    foreignKey({ name: "workflow_versions_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    foreignKey({ name: "workflow_versions_workflow_fk", columns: [t.workflowId, t.subAccountId], foreignColumns: [workflows.id, workflows.subAccountId] }).onDelete("cascade"),
    index("workflow_versions_workflow_idx").on(t.workflowId, t.createdAt),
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
    /** Held by a runner until this time: nobody else may claim the run, even when something makes it due meanwhile. */
    lockedUntil: timestamp("locked_until", { withTimezone: true }),
    lastError: text("last_error"),
    /** What started this run, for steps that act on it (e.g. the Facebook / Instagram comment: { social: { account, comment, identity } }). */
    context: jsonb("context").$type<Record<string, unknown>>().notNull().default({}),
    /**
     * The appointment whose trigger started this run (docs/AUTOMATIONS.md "Appointments"): its messages, waits and steps
     * are about that one, never another booking of the same contact. Null for other triggers. No foreign key: a run keeps
     * the id of a deleted appointment, so it doesn't turn to another one.
     */
    appointmentId: uuid("appointment_id"),
    enrolledAt: timestamp("enrolled_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "workflow_enrollments_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    foreignKey({ name: "workflow_enrollments_workflow_fk", columns: [t.workflowId, t.subAccountId], foreignColumns: [workflows.id, workflows.subAccountId] }).onDelete("cascade"),
    check("workflow_enrollments_status_check", sql`${t.status} in ('active', 'completed', 'failed', 'cancelled')`),
    // One live enrollment per contact per workflow; for appointment triggers, one per appointment.
    uniqueIndex("workflow_enrollments_live_key").on(t.workflowId, t.contactId, sql`coalesce(${t.appointmentId}, '00000000-0000-0000-0000-000000000000'::uuid)`).where(sql`${t.status} = 'active'`),
    index("workflow_enrollments_due_idx").on(t.nextRunAt).where(sql`${t.status} = 'active'`),
    index("workflow_enrollments_workflow_idx").on(t.workflowId, t.status),
    index("workflow_enrollments_contact_idx").on(t.workflowId, t.contactId),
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
    // Per-account counts by date (dashboard and reports: "automations completed").
    index("workflow_events_sub_account_created_idx").on(t.subAccountId, t.createdAt),
    index("workflow_events_contact_idx").on(t.contactId, t.createdAt.desc()),
  ],
);

/**
 * WhatsApp messages "Notify team" sent to the team (docs/AUTOMATIONS.md "Notify team on WhatsApp"): never a contact,
 * conversation or message row. Kept for the delivery status, the 24-hour window of the official number and to keep a
 * teammate's reply out of Conversations. Written only by app_service functions; admins can read it (phone numbers).
 */
export const teamWhatsappSends = pgTable(
  "team_whatsapp_sends",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    /** The run it belongs to (no foreign keys: the row stays when the workflow goes). */
    workflowId: uuid("workflow_id"),
    enrollmentId: uuid("enrollment_id"),
    stepIndex: integer("step_index"),
    /** The team member; null for a number typed in the step. */
    userId: uuid("user_id").references(() => profiles.id, { onDelete: "set null" }),
    /** Who it was for, as the run's log names them. */
    recipient: text("recipient").notNull(),
    /** In full, with the country code: +919876543210. */
    phone: text("phone").notNull(),
    channel: text("channel").notNull(),
    messagingChannelId: uuid("messaging_channel_id"),
    template: text("template"),
    status: text("status").notNull(),
    providerMessageId: text("provider_message_id"),
    error: text("error"),
    /** Their last message to the number after this one (opens WhatsApp's 24-hour window). */
    lastInboundAt: timestamp("last_inbound_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "team_whatsapp_sends_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    check("team_whatsapp_sends_channel_check", sql`${t.channel} in ('whatsapp', 'whatsapp_qr')`),
    check("team_whatsapp_sends_status_check", sql`${t.status} in ('sent', 'delivered', 'read', 'failed', 'skipped')`),
    check("team_whatsapp_sends_phone_check", sql`${t.phone} ~ '^\\+[0-9]{6,15}$'`),
    uniqueIndex("team_whatsapp_sends_provider_unique").on(t.channel, t.providerMessageId),
    index("team_whatsapp_sends_phone_idx").on(t.subAccountId, t.phone, t.createdAt.desc()),
    index("team_whatsapp_sends_user_idx").on(t.userId),
  ],
);

/**
 * A trigger link: a tracked link for messages ({{trigger_link.<slug>}}). Each contact gets their own
 * signed copy; a click is recorded, starts "Trigger link clicked" workflows and goes to the
 * destination.
 */
export const triggerLinks = pgTable(
  "trigger_links",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    agencyId: uuid("agency_id").notNull(),
    subAccountId: uuid("sub_account_id").notNull(),
    name: text("name").notNull(),
    slug: text("slug").notNull(),
    destinationUrl: text("destination_url").notNull(),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "trigger_links_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    unique("trigger_links_slug_key").on(t.subAccountId, t.slug),
    unique("trigger_links_id_sub_account_key").on(t.id, t.subAccountId),
    check("trigger_links_slug_check", sql`${t.slug} ~ '^[a-z0-9][a-z0-9-]{0,48}$'`),
  ],
);

export const triggerLinkClicks = pgTable(
  "trigger_link_clicks",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    agencyId: uuid("agency_id").notNull(),
    subAccountId: uuid("sub_account_id").notNull(),
    linkId: uuid("link_id").notNull(),
    contactId: uuid("contact_id").references(() => contacts.id, { onDelete: "set null" }),
    clickedAt: timestamp("clicked_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "trigger_link_clicks_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    foreignKey({ name: "trigger_link_clicks_link_fk", columns: [t.linkId, t.subAccountId], foreignColumns: [triggerLinks.id, triggerLinks.subAccountId] }).onDelete("cascade"),
    index("trigger_link_clicks_link_idx").on(t.linkId, t.clickedAt),
  ],
);

/**
 * Manual actions (docs/AUTOMATIONS-MCP.md "Manual actions"; GHL's Manual Actions): a call, WhatsApp message or email an
 * automation's "Manual action" step asks the team to do by hand. The run waits at that step until someone marks it done
 * or skips it in the queue (Contacts → Manual actions); then it carries on at once. `resumedAt`: when the run moved on
 * (or was stopped), so a later visit to the same step (Go to step) asks again.
 */
export const manualActions = pgTable(
  "manual_actions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    workflowId: uuid("workflow_id").notNull(),
    enrollmentId: uuid("enrollment_id")
      .notNull()
      .references(() => workflowEnrollments.id, { onDelete: "cascade" }),
    stepIndex: integer("step_index").notNull(),
    contactId: uuid("contact_id").notNull(),
    kind: text("kind").notNull().default("call"),
    title: text("title").notNull(),
    instructions: text("instructions").notNull().default(""),
    assignedUserId: uuid("assigned_user_id").references(() => profiles.id, { onDelete: "set null" }),
    status: text("status").notNull().default("pending"),
    note: text("note").notNull().default(""),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    completedBy: uuid("completed_by").references(() => profiles.id, { onDelete: "set null" }),
    resumedAt: timestamp("resumed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "manual_actions_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    foreignKey({ name: "manual_actions_workflow_fk", columns: [t.workflowId, t.subAccountId], foreignColumns: [workflows.id, workflows.subAccountId] }).onDelete("cascade"),
    foreignKey({ name: "manual_actions_contact_fk", columns: [t.contactId, t.subAccountId], foreignColumns: [contacts.id, contacts.subAccountId] }).onDelete("cascade"),
    check("manual_actions_kind_check", sql`${t.kind} in ('call', 'whatsapp', 'email', 'other')`),
    check("manual_actions_status_check", sql`${t.status} in ('pending', 'done', 'skipped', 'cancelled')`),
    check("manual_actions_note_check", sql`char_length(${t.note}) <= 2000`),
    // One open action per run and step.
    uniqueIndex("manual_actions_live_key").on(t.enrollmentId, t.stepIndex).where(sql`${t.resumedAt} is null`),
    index("manual_actions_queue_idx").on(t.subAccountId, t.status, t.createdAt),
    index("manual_actions_contact_idx").on(t.contactId),
  ],
);
