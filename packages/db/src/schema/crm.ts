import { sql, type SQL } from "drizzle-orm";
import {
  bigint, boolean,
  check,
  customType,
  foreignKey,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { profiles, subAccounts } from "./tenancy";

const tsvector = customType<{ data: string }>({
  dataType() {
    return "tsvector";
  },
});

const tenantColumns = {
  agencyId: uuid("agency_id").notNull(),
  subAccountId: uuid("sub_account_id").notNull(),
};

const timestamps = {
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
};

/**
 * A business that contacts work at (docs/CONTACTS.md "Companies"). Contacts link to one with contacts.company_id;
 * the database keeps their company name in step and links a typed company name to the account's company of that name.
 */
export const companies = pgTable(
  "companies",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    name: text("name").notNull(),
    website: text("website"),
    phone: text("phone"),
    email: text("email"),
    address: text("address"),
    /** Billing details (docs/PAYMENTS.md "Client billing details"): GSTIN, PAN and the GST state code of the billing address. */
    gstin: text("gstin"),
    pan: text("pan"),
    stateCode: text("state_code"),
    industry: text("industry"),
    description: text("description"),
    ownerUserId: uuid("owner_user_id").references(() => profiles.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [
    foreignKey({
      name: "companies_sub_account_fk",
      columns: [t.subAccountId, t.agencyId],
      foreignColumns: [subAccounts.id, subAccounts.agencyId],
    }).onDelete("cascade"),
    unique("companies_id_sub_account_key").on(t.id, t.subAccountId),
    check("companies_name_check", sql`length(btrim(${t.name})) between 1 and 200`),
    check("companies_description_check", sql`length(${t.description}) <= 5000`),
    check("companies_gstin_check", sql`${t.gstin} is null or ${t.gstin} ~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$'`),
    check("companies_pan_check", sql`${t.pan} is null or ${t.pan} ~ '^[A-Z]{5}[0-9]{4}[A-Z]$'`),
    check("companies_state_check", sql`${t.stateCode} is null or ${t.stateCode} ~ '^[0-9]{2}$'`),
    // One company per name in an account, so a typed company name links to exactly one.
    uniqueIndex("companies_sub_account_name_key").on(t.subAccountId, sql`lower(btrim(${t.name}))`),
  ],
);

export const contacts = pgTable(
  "contacts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    firstName: text("first_name"),
    lastName: text("last_name"),
    email: text("email"),
    phone: text("phone"),
    companyName: text("company_name"),
    /** The linked company (docs/CONTACTS.md "Companies"); company_name follows its name. Foreign key in SQL. */
    companyId: uuid("company_id"),
    tags: text("tags").array().notNull().default(sql`'{}'::text[]`),
    customFields: jsonb("custom_fields").$type<Record<string, unknown>>().notNull().default({}),
    source: text("source"),
    /** Lead score (docs/CONTACTS.md "Lead score"): points added or taken by automations or the team; can go below 0. */
    leadScore: integer("lead_score").notNull().default(0),
    ownerUserId: uuid("owner_user_id").references(() => profiles.id, { onDelete: "set null" }),
    /**
     * Someone on the team (docs/COURSES.md "Team in the portal"): their own member-portal identity in this account, with
     * every course and the community. Set only by `app.team_portal_sync` (a trigger refuses anything else); null again
     * when they lose Courses and Community here. Their access never starts automations or counts as a member.
     */
    teamUserId: uuid("team_user_id").references(() => profiles.id, { onDelete: "set null" }),
    /**
     * Blocked from the account's courses and community (docs/COURSES.md "Remove a member"): no purchase, automation,
     * bundle or join request gives them access until someone unblocks them. Set only by `app.remove_member` /
     * `app.unblock_member` (a trigger refuses anything else).
     */
    portalBlockedAt: timestamp("portal_blocked_at", { withTimezone: true }),
    portalBlockedBy: uuid("portal_blocked_by").references(() => profiles.id, { onDelete: "set null" }),
    // "Block messages from this contact" (docs/CONVERSATIONS.md "Blocking a contact"): their inbound messages are dropped.
    messagesBlockedAt: timestamp("messages_blocked_at", { withTimezone: true }),
    messagesBlockedBy: uuid("messages_blocked_by").references(() => profiles.id, { onDelete: "set null" }),
    /** Set when the contact unsubscribes from marketing email (broadcasts and automation emails skip them). */
    unsubscribedAt: timestamp("unsubscribed_at", { withTimezone: true }),
    /** Email deliverability: "bounced" (hard bounce) or "complained" (marked as spam) stop all email to them. */
    emailStatus: text("email_status").notNull().default("ok"),
    /** Do not disturb: no messages at all on these channels ("email", "whatsapp" = API and QR), from anyone or anything. Set by the team or a STOP reply. */
    dndChannels: text("dnd_channels").array().notNull().default(sql`'{}'::text[]`),
    emailStatusAt: timestamp("email_status_at", { withTimezone: true }),
    /**
     * A WhatsApp group (docs/CONVERSATIONS.md "WhatsApp groups"): its id ("1203…@g.us"); the contact has no phone. Set when
     * a group is turned on under a WhatsApp (QR) number's Groups.
     */
    waGroupJid: text("wa_group_jid"),
    /** The WhatsApp (QR) number in the group: messages to the group go from it, and only its messages come in. Null: off. Foreign key in SQL. */
    waGroupChannelId: uuid("wa_group_channel_id"),
    /** Full-text search over name, email, phone and company (Postgres first; a search engine later if needed). */
    search: tsvector("search").generatedAlwaysAs(
      (): SQL =>
        sql`to_tsvector('simple', coalesce(first_name, '') || ' ' || coalesce(last_name, '') || ' ' || coalesce(email, '') || ' ' || coalesce(phone, '') || ' ' || coalesce(company_name, ''))`,
    ),
    ...timestamps,
  },
  (t) => [
    foreignKey({
      name: "contacts_sub_account_fk",
      columns: [t.subAccountId, t.agencyId],
      foreignColumns: [subAccounts.id, subAccounts.agencyId],
    }).onDelete("cascade"),
    unique("contacts_id_sub_account_key").on(t.id, t.subAccountId),
    check("contacts_email_status_check", sql`${t.emailStatus} in ('ok', 'bounced', 'complained')`),
    check("contacts_wa_group_check", sql`${t.waGroupJid} is null or (${t.waGroupJid} ~ '^[0-9]+(-[0-9]+)?@g\\.us$' and ${t.phone} is null and ${t.email} is null)`),
    check("contacts_wa_group_channel_check", sql`${t.waGroupChannelId} is null or ${t.waGroupJid} is not null`),
    uniqueIndex("contacts_wa_group_key").on(t.subAccountId, t.waGroupJid).where(sql`${t.waGroupJid} is not null`),
    uniqueIndex("contacts_team_user_key").on(t.subAccountId, t.teamUserId).where(sql`${t.teamUserId} is not null`),
    index("contacts_team_user_idx").on(t.teamUserId).where(sql`${t.teamUserId} is not null`),
    index("contacts_portal_blocked_idx").on(t.subAccountId).where(sql`${t.portalBlockedAt} is not null`),
    index("contacts_messages_blocked_idx").on(t.subAccountId).where(sql`${t.messagesBlockedAt} is not null`),
    check("contacts_dnd_channels_check", sql`${t.dndChannels} <@ array['email', 'whatsapp']::text[]`),
    index("contacts_sub_account_created_idx").on(t.subAccountId, t.createdAt.desc()),
    // Read backwards for a plain `order by created_at desc` (nulls first), which the index above (Drizzle's desc() is nulls
    // last) can't sort. Ascending, so contacts of one import (the same created_at) stay in order in oldest-first lists.
    index("contacts_sub_account_created_asc_idx").on(t.subAccountId, t.createdAt),
    index("contacts_search_idx").using("gin", t.search),
    index("contacts_tags_idx").using("gin", t.tags),
    index("contacts_company_idx").on(t.companyId).where(sql`${t.companyId} is not null`),
    // One contact per email per sub-account (like GHL's duplicate check).
    uniqueIndex("contacts_sub_account_email_key")
      .on(t.subAccountId, sql`lower(${t.email})`)
      .where(sql`${t.email} is not null`),
    // And one contact per phone number (docs/CONTACTS.md "One number, one contact"), compared with its country code. Left out: one client
    // account and one test number (kept as a fingerprint) whose older duplicates stay as they are; new ones are refused there too
    // (app.contact_identity). Groups have no number.
    uniqueIndex("contacts_phone_digits_key")
      .on(t.subAccountId, sql`app.phone_digits(${t.phone})`)
      .where(sql`${t.phone} is not null and ${t.waGroupJid} is null and ${t.subAccountId} <> '9616a0ab-dee7-4fc5-ab0a-eb29ac2af6c9' and md5(app.phone_digits(${t.phone})) <> 'f92247a98b3566ee81d924ee2fbe0974'`),
  ],
);

export const customFieldType = pgEnum("custom_field_type", [
  "text",
  "number",
  "date",
  "select",
  "checkbox",
  "url",
  "textarea",
  "phone",
  "email",
  "monetary",
  "multi_select",
  "radio",
  "time",
  "datetime",
  "list",
]);

/** Which kind of record a custom field belongs to. */
export const customFieldObject = pgEnum("custom_field_object", ["contact", "opportunity"]);

/**
 * Headings that custom fields are grouped under on a contact (or deal), in `position` order.
 * `system` groups are seeded for every client account (`system_key` qualifying / tracking) and
 * can't be renamed or deleted; deleting a user group moves its fields to "Ungrouped".
 */
export const customFieldGroups = pgTable(
  "custom_field_groups",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    object: customFieldObject("object").notNull().default("contact"),
    name: text("name").notNull(),
    position: integer("position").notNull().default(0),
    kind: text("kind").notNull().default("user"),
    systemKey: text("system_key"),
    ...timestamps,
  },
  (t) => [
    foreignKey({
      name: "custom_field_groups_sub_account_fk",
      columns: [t.subAccountId, t.agencyId],
      foreignColumns: [subAccounts.id, subAccounts.agencyId],
    }).onDelete("cascade"),
    unique("custom_field_groups_id_sub_unique").on(t.id, t.subAccountId),
    uniqueIndex("custom_field_groups_name_unique").on(t.subAccountId, t.object, sql`lower(${t.name})`),
    uniqueIndex("custom_field_groups_system_unique").on(t.subAccountId, t.object, t.systemKey).where(sql`${t.systemKey} is not null`),
    index("custom_field_groups_sub_account_idx").on(t.subAccountId, t.object, t.position),
    check("custom_field_groups_name_check", sql`length(trim(${t.name})) between 1 and 40`),
    check("custom_field_groups_kind_check", sql`${t.kind} in ('user', 'system')`),
    check("custom_field_groups_system_check", sql`(${t.kind} = 'system') = (${t.systemKey} is not null)`),
  ],
);

/**
 * Extra contact fields defined per sub-account. Values live in contacts.custom_fields under
 * the definition's `key`, validated in packages/core against these definitions.
 */
export const customFieldDefinitions = pgTable(
  "custom_field_definitions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    object: customFieldObject("object").notNull().default("contact"),
    key: text("key").notNull(),
    label: text("label").notNull(),
    type: customFieldType("type").notNull().default("text"),
    /** Choices for select / multi_select / radio fields. */
    options: text("options").array().notNull().default(sql`'{}'::text[]`),
    /** The group (heading) the field shows under; null = Ungrouped. */
    groupId: uuid("group_id"),
    /** Old free-text grouping, kept in step with the group's name for one release (read-compatible). */
    folder: text("folder"),
    /** Made by the app (e.g. tracking fields); people can't delete it. */
    isSystem: boolean("is_system").notNull().default(false),
    /** Filled by the app only; shown but not editable on the contact. */
    readOnly: boolean("read_only").notNull().default(false),
    placeholder: text("placeholder"),
    position: integer("position").notNull().default(0),
    ...timestamps,
  },
  (t) => [
    foreignKey({
      name: "custom_field_definitions_sub_account_fk",
      columns: [t.subAccountId, t.agencyId],
      foreignColumns: [subAccounts.id, subAccounts.agencyId],
    }).onDelete("cascade"),
    unique("custom_field_definitions_key_unique").on(t.subAccountId, t.object, t.key),
    index("custom_field_definitions_sub_account_idx").on(t.subAccountId, t.object, t.position),
  ],
);

export const contactNotes = pgTable(
  "contact_notes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    contactId: uuid("contact_id").notNull(),
    body: text("body").notNull(),
    authorUserId: uuid("author_user_id").references(() => profiles.id, { onDelete: "set null" }),
    /** Pinned notes stay at the top of the contact's notes (docs/CONTACTS.md "Pinned notes"). */
    pinnedAt: timestamp("pinned_at", { withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    foreignKey({
      name: "contact_notes_sub_account_fk",
      columns: [t.subAccountId, t.agencyId],
      foreignColumns: [subAccounts.id, subAccounts.agencyId],
    }).onDelete("cascade"),
    // The contact must live in the same sub-account as the note.
    foreignKey({
      name: "contact_notes_contact_fk",
      columns: [t.contactId, t.subAccountId],
      foreignColumns: [contacts.id, contacts.subAccountId],
    }).onDelete("cascade"),
    index("contact_notes_contact_idx").on(t.contactId, t.createdAt.desc()),
  ],
);

/**
 * A phone call logged by hand on a contact (docs/CONTACTS.md "Call log"; GoHighLevel's "Log a call"): the app makes no
 * calls itself, so the team records the ones they made or took on their own phones, with the outcome, how long it took
 * and notes. Same access as notes (Contacts module and the person's data scope).
 */
export const contactCalls = pgTable(
  "contact_calls",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    contactId: uuid("contact_id").notNull(),
    direction: text("direction").notNull().default("outbound"),
    outcome: text("outcome").notNull(),
    durationSeconds: integer("duration_seconds"),
    notes: text("notes"),
    calledAt: timestamp("called_at", { withTimezone: true }).notNull().defaultNow(),
    loggedBy: uuid("logged_by").references(() => profiles.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [
    foreignKey({ name: "contact_calls_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    foreignKey({ name: "contact_calls_contact_fk", columns: [t.contactId, t.subAccountId], foreignColumns: [contacts.id, contacts.subAccountId] }).onDelete("cascade"),
    index("contact_calls_contact_idx").on(t.contactId, t.calledAt.desc()),
    index("contact_calls_sub_account_idx").on(t.subAccountId, t.calledAt),
    check("contact_calls_direction_check", sql`${t.direction} in ('outbound', 'inbound')`),
    check("contact_calls_outcome_check", sql`${t.outcome} in ('connected', 'no_answer', 'voicemail', 'busy', 'wrong_number')`),
    check("contact_calls_duration_check", sql`${t.durationSeconds} is null or ${t.durationSeconds} between 0 and 86400`),
    check("contact_calls_notes_check", sql`${t.notes} is null or length(${t.notes}) <= 10000`),
  ],
);

/**
 * A file the team attached to a contact (GHL contact "Documents"): a contract, an ID, a brief. The file is in the
 * private Storage bucket "contact-files" ("supabase") or Cloudflare R2's private bucket ("r2", new files once R2 is set up)
 * at `path` ("<sub_account_id>/<contact_id>/<random>/<file name>"); its size and type are read from storage after the
 * upload (docs/CONTACTS.md "Files").
 */
export const contactFiles = pgTable(
  "contact_files",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    contactId: uuid("contact_id").notNull(),
    path: text("path").notNull(),
    storage: text("storage").notNull().default("supabase"),
    name: text("name").notNull(),
    sizeBytes: bigint("size_bytes", { mode: "number" }).notNull(),
    mimeType: text("mime_type").notNull(),
    uploadedBy: uuid("uploaded_by").references(() => profiles.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "contact_files_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    foreignKey({ name: "contact_files_contact_fk", columns: [t.contactId, t.subAccountId], foreignColumns: [contacts.id, contacts.subAccountId] }).onDelete("cascade"),
    uniqueIndex("contact_files_path_idx").on(t.path),
    index("contact_files_contact_idx").on(t.contactId, t.createdAt.desc()),
    index("contact_files_sub_account_idx").on(t.subAccountId),
    check("contact_files_name_check", sql`length(${t.name}) between 1 and 200`),
    check("contact_files_path_check", sql`length(${t.path}) <= 400`),
    check("contact_files_size_check", sql`${t.sizeBytes} between 1 and 21474836480 and (${t.storage} = 'r2' or ${t.sizeBytes} <= 26214400)`),
    check("contact_files_storage_check", sql`${t.storage} in ('supabase', 'r2')`),
    check("contact_files_type_check", sql`length(${t.mimeType}) between 1 and 120`),
  ],
);

/**
 * A contact's other emails (docs/CONTACTS.md "One number, one contact"): the address typed by someone who signed up,
 * booked or paid with a phone number this contact already has, and the emails of contacts merged into it. The contact's
 * own email (contacts.email) stays the primary one: messages go there. Forms, incoming emails and the member portal's
 * sign-in find the contact by these too. `can_sign_in` is off for an address typed on a public page onto a contact that
 * already has courses, orders or documents, until the team allows it: knowing someone's number must not open their account.
 */
export const contactEmails = pgTable(
  "contact_emails",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    contactId: uuid("contact_id").notNull(),
    /** Lower case. */
    email: text("email").notNull(),
    /** form (typed on a public page), merge, team, import. */
    source: text("source").notNull().default("team"),
    canSignIn: boolean("can_sign_in").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "contact_emails_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    foreignKey({ name: "contact_emails_contact_fk", columns: [t.contactId, t.subAccountId], foreignColumns: [contacts.id, contacts.subAccountId] }).onDelete("cascade"),
    uniqueIndex("contact_emails_key").on(t.subAccountId, t.email),
    index("contact_emails_contact_idx").on(t.contactId),
    check("contact_emails_email_check", sql`${t.email} = lower(btrim(${t.email})) and length(${t.email}) between 3 and 320 and ${t.email} ~ '^[^@[:space:]]+@[^@[:space:]]+$'`),
    check("contact_emails_source_check", sql`${t.source} in ('form', 'merge', 'team', 'import')`),
  ],
);

/**
 * The log of merged contacts (docs/CONTACTS.md "What a merge does"): which contact was merged into which, both as they
 * were before, how many records of each kind moved, and the records that couldn't move because the kept contact had the
 * same one (the same course twice, two likes on one post). Written only by app.merge_contacts; read by the team.
 */
export const contactMerges = pgTable(
  "contact_merges",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    keptContactId: uuid("kept_contact_id").notNull(),
    /** The contact that's gone. */
    mergedId: uuid("merged_id").notNull(),
    merged: jsonb("merged").$type<Record<string, unknown>>().notNull(),
    keptBefore: jsonb("kept_before").$type<Record<string, unknown>>().notNull(),
    moved: jsonb("moved").$type<Record<string, number>>().notNull().default({}),
    same: jsonb("same").$type<Record<string, unknown[]>>().notNull().default({}),
    /** Names a bulk run ("phone-duplicates-2027-01"); null for a merge made by hand. */
    batch: text("batch"),
    mergedBy: uuid("merged_by").references(() => profiles.id, { onDelete: "set null" }),
    /** The time of this very merge, not of its transaction: merges are undone newest first. */
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().default(sql`clock_timestamp()`),
    /** Set by `app.undo_merge`: the merged contact is back. */
    undoneAt: timestamp("undone_at", { withTimezone: true }),
  },
  (t) => [
    foreignKey({ name: "contact_merges_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    foreignKey({ name: "contact_merges_kept_fk", columns: [t.keptContactId, t.subAccountId], foreignColumns: [contacts.id, contacts.subAccountId] }).onDelete("cascade"),
    uniqueIndex("contact_merges_merged_key").on(t.mergedId).where(sql`${t.undoneAt} is null`),
    index("contact_merges_kept_idx").on(t.keptContactId),
    index("contact_merges_sub_account_idx").on(t.subAccountId, t.createdAt),
  ],
);

/**
 * Every row a merge changed, moved, added or removed, as it was before and after (`app.merge_contacts_core`), so
 * `app.undo_merge` can put both contacts back. Copies of all sorts of records: no one but those functions may read it.
 */
export const contactMergeRows = pgTable(
  "contact_merge_rows",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    mergeId: uuid("merge_id").notNull().references(() => contactMerges.id, { onDelete: "cascade" }),
    tableName: text("table_name").notNull(),
    /** The row's primary key. */
    rowKey: jsonb("row_key").$type<Record<string, unknown>>().notNull(),
    /** Null for a row the merge added. */
    before: jsonb("before").$type<Record<string, unknown>>(),
    /** Null for a row the merge removed. */
    after: jsonb("after").$type<Record<string, unknown>>(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "contact_merge_rows_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    uniqueIndex("contact_merge_rows_key").on(t.mergeId, t.tableName, t.rowKey),
  ],
);

/**
 * A follow-up on a contact (GHL "Tasks"): a call to make, a document to send. Assigned to someone on the
 * account's team (or nobody), optionally due at a time, open until marked done. Made by people, the MCP
 * connector or the "Create task" automation step.
 */
export const contactTasks = pgTable(
  "contact_tasks",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    contactId: uuid("contact_id").notNull(),
    title: text("title").notNull(),
    body: text("body").notNull().default(""),
    dueAt: timestamp("due_at", { withTimezone: true }),
    assignedUserId: uuid("assigned_user_id").references(() => profiles.id, { onDelete: "set null" }),
    status: text("status").notNull().default("open"),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    completedBy: uuid("completed_by").references(() => profiles.id, { onDelete: "set null" }),
    /** Null: made by an automation (or the person was removed). */
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    /** Recurring tasks: when it's marked done, the next one is added this much later (docs/CONTACTS.md). */
    repeatEvery: integer("repeat_every"),
    repeatUnit: text("repeat_unit"),
    /** The task added when this one was done, so marking it done twice adds only one. */
    nextTaskId: uuid("next_task_id"),
    ...timestamps,
  },
  (t) => [
    foreignKey({
      name: "contact_tasks_next_task_fk",
      columns: [t.nextTaskId],
      foreignColumns: [t.id],
    }).onDelete("set null"),
    check(
      "contact_tasks_repeat_check",
      sql`(${t.repeatEvery} is null and ${t.repeatUnit} is null) or (${t.repeatEvery} between 1 and 365 and ${t.repeatUnit} in ('days', 'weeks', 'months', 'years'))`,
    ),
    check("contact_tasks_repeat_due_check", sql`${t.repeatEvery} is null or ${t.dueAt} is not null`),
    foreignKey({
      name: "contact_tasks_sub_account_fk",
      columns: [t.subAccountId, t.agencyId],
      foreignColumns: [subAccounts.id, subAccounts.agencyId],
    }).onDelete("cascade"),
    foreignKey({
      name: "contact_tasks_contact_fk",
      columns: [t.contactId, t.subAccountId],
      foreignColumns: [contacts.id, contacts.subAccountId],
    }).onDelete("cascade"),
    check("contact_tasks_status_check", sql`${t.status} in ('open', 'done')`),
    check("contact_tasks_title_check", sql`length(${t.title}) between 1 and 200`),
    check("contact_tasks_body_check", sql`length(${t.body}) <= 5000`),
    index("contact_tasks_list_idx").on(t.subAccountId, t.status, t.dueAt),
    index("contact_tasks_contact_idx").on(t.contactId, t.status),
    index("contact_tasks_assignee_idx").on(t.assignedUserId, t.status, t.dueAt),
  ],
);

export const opportunityStatus = pgEnum("opportunity_status", ["open", "won", "lost", "abandoned"]);

export const pipelines = pgTable(
  "pipelines",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    name: text("name").notNull(),
    // Off: one contact has at most one open deal in this pipeline (docs/CONTACTS.md "Duplicate deals").
    allowDuplicateDeals: boolean("allow_duplicate_deals").notNull().default(false),
    ...timestamps,
  },
  (t) => [
    foreignKey({
      name: "pipelines_sub_account_fk",
      columns: [t.subAccountId, t.agencyId],
      foreignColumns: [subAccounts.id, subAccounts.agencyId],
    }).onDelete("cascade"),
    unique("pipelines_id_sub_account_key").on(t.id, t.subAccountId),
    index("pipelines_sub_account_idx").on(t.subAccountId),
  ],
);

export const pipelineStages = pgTable(
  "pipeline_stages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    pipelineId: uuid("pipeline_id").notNull(),
    name: text("name").notNull(),
    position: integer("position").notNull().default(0),
    ...timestamps,
  },
  (t) => [
    foreignKey({
      name: "pipeline_stages_sub_account_fk",
      columns: [t.subAccountId, t.agencyId],
      foreignColumns: [subAccounts.id, subAccounts.agencyId],
    }).onDelete("cascade"),
    foreignKey({
      name: "pipeline_stages_pipeline_fk",
      columns: [t.pipelineId, t.subAccountId],
      foreignColumns: [pipelines.id, pipelines.subAccountId],
    }).onDelete("cascade"),
    unique("pipeline_stages_id_pipeline_key").on(t.id, t.pipelineId),
    index("pipeline_stages_pipeline_idx").on(t.pipelineId, t.position),
  ],
);

export const opportunities = pgTable(
  "opportunities",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    pipelineId: uuid("pipeline_id").notNull(),
    stageId: uuid("stage_id").notNull(),
    contactId: uuid("contact_id").notNull(),
    title: text("title").notNull(),
    value: numeric("value", { precision: 14, scale: 2 }).notNull().default("0"),
    currency: text("currency").notNull().default("INR"),
    status: opportunityStatus("status").notNull().default("open"),
    lostReason: text("lost_reason"),
    /** When it was marked won (set by the opportunity_won_at trigger, cleared when reopened); for "deals won" goals. */
    wonAt: timestamp("won_at", { withTimezone: true }),
    customFields: jsonb("custom_fields").$type<Record<string, unknown>>().notNull().default({}),
    ownerUserId: uuid("owner_user_id").references(() => profiles.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [
    foreignKey({
      name: "opportunities_sub_account_fk",
      columns: [t.subAccountId, t.agencyId],
      foreignColumns: [subAccounts.id, subAccounts.agencyId],
    }).onDelete("cascade"),
    foreignKey({
      name: "opportunities_pipeline_fk",
      columns: [t.pipelineId, t.subAccountId],
      foreignColumns: [pipelines.id, pipelines.subAccountId],
    }).onDelete("cascade"),
    // Stage must belong to the opportunity's pipeline; a stage with deals can't be deleted.
    foreignKey({
      name: "opportunities_stage_fk",
      columns: [t.stageId, t.pipelineId],
      foreignColumns: [pipelineStages.id, pipelineStages.pipelineId],
    }).onDelete("restrict"),
    foreignKey({
      name: "opportunities_contact_fk",
      columns: [t.contactId, t.subAccountId],
      foreignColumns: [contacts.id, contacts.subAccountId],
    }).onDelete("cascade"),
    index("opportunities_pipeline_stage_idx").on(t.pipelineId, t.stageId),
    // The dashboard's open and won deals of one account.
    index("opportunities_sub_account_status_idx").on(t.subAccountId, t.status),
    index("opportunities_contact_idx").on(t.contactId),
    // For foreign keys that keep a link inside one account (custom object records ↔ deals).
    unique("opportunities_id_sub_account_key").on(t.id, t.subAccountId),
  ],
);

/**
 * Each time a deal enters a stage: added, moved, or moved to another pipeline. Written only by the
 * app.opportunity_stage_move trigger; read by the pipeline report (docs/REPORTING.md "Pipeline"). No foreign key to
 * the stage, so a deleted stage's history stays (the report leaves it out).
 */
export const dealStageMoves = pgTable(
  "deal_stage_moves",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    opportunityId: uuid("opportunity_id").notNull().references(() => opportunities.id, { onDelete: "cascade" }),
    pipelineId: uuid("pipeline_id").notNull(),
    /** Null when the deal was added (or arrived from another pipeline). */
    fromStageId: uuid("from_stage_id"),
    stageId: uuid("stage_id").notNull(),
    movedBy: uuid("moved_by").references(() => profiles.id, { onDelete: "set null" }),
    movedAt: timestamp("moved_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: "deal_stage_moves_sub_account_fk",
      columns: [t.subAccountId, t.agencyId],
      foreignColumns: [subAccounts.id, subAccounts.agencyId],
    }).onDelete("cascade"),
    index("deal_stage_moves_pipeline_idx").on(t.pipelineId, t.movedAt),
    index("deal_stage_moves_opportunity_idx").on(t.opportunityId, t.movedAt),
  ],
);

/**
 * A deal's other changes for its History (docs/CONTACTS.md "Deal history"): value, owner and status, with who and
 * when. Written only by the app.opportunity_change trigger (stage moves are in deal_stage_moves). Old and new values are
 * kept as text: the amount, the owner's profile id, or the status.
 */
export const dealChanges = pgTable(
  "deal_changes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    opportunityId: uuid("opportunity_id").notNull().references(() => opportunities.id, { onDelete: "cascade" }),
    /** "value", "owner" or "status". */
    field: text("field").notNull(),
    oldValue: text("old_value"),
    newValue: text("new_value"),
    changedBy: uuid("changed_by").references(() => profiles.id, { onDelete: "set null" }),
    changedAt: timestamp("changed_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: "deal_changes_sub_account_fk",
      columns: [t.subAccountId, t.agencyId],
      foreignColumns: [subAccounts.id, subAccounts.agencyId],
    }).onDelete("cascade"),
    index("deal_changes_opportunity_idx").on(t.opportunityId, t.changedAt),
  ],
);

/**
 * Account-wide reusable values (support email, booking link, office hours…), inserted into
 * messages and pages as {{custom_values.<key>}}. Change once, updates everywhere.
 */
export const customValues = pgTable(
  "custom_values",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    key: text("key").notNull(),
    name: text("name").notNull(),
    value: text("value").notNull().default(""),
    folder: text("folder"),
    ...timestamps,
  },
  (t) => [
    foreignKey({
      name: "custom_values_sub_account_fk",
      columns: [t.subAccountId, t.agencyId],
      foreignColumns: [subAccounts.id, subAccounts.agencyId],
    }).onDelete("cascade"),
    unique("custom_values_key_unique").on(t.subAccountId, t.key),
  ],
);

/**
 * Smart lists (docs/CONTACTS.md): saved contact filters, shared by everyone in the client account. The list's
 * members are computed when it's opened (never stored), so new contacts join and leave on their own.
 */
export const contactSmartLists = pgTable(
  "contact_smart_lists",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    name: text("name").notNull(),
    filter: jsonb("filter").$type<Record<string, unknown>>().notNull().default({}),
    position: integer("position").notNull().default(0),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [
    foreignKey({
      name: "contact_smart_lists_sub_account_fk",
      columns: [t.subAccountId, t.agencyId],
      foreignColumns: [subAccounts.id, subAccounts.agencyId],
    }).onDelete("cascade"),
    index("contact_smart_lists_sub_account_idx").on(t.subAccountId, t.position),
    uniqueIndex("contact_smart_lists_name_key").on(t.subAccountId, sql`lower(${t.name})`),
    check("contact_smart_lists_name_check", sql`length(btrim(${t.name})) between 1 and 80`),
  ],
);

/**
 * Tags made ahead of time (Contacts › Tags › New tag; MCP create_tag), so they can be picked before any contact has
 * them (docs/CONTACTS.md "Manage tags"). A tag on a contact is still plain text in contacts.tags; this list only adds
 * tags no contact has yet. Renaming or deleting a tag updates it too.
 */
export const contactTags = pgTable(
  "contact_tags",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    name: text("name").notNull(),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [
    foreignKey({
      name: "contact_tags_sub_account_fk",
      columns: [t.subAccountId, t.agencyId],
      foreignColumns: [subAccounts.id, subAccounts.agencyId],
    }).onDelete("cascade"),
    uniqueIndex("contact_tags_name_key").on(t.subAccountId, sql`lower(${t.name})`),
    check("contact_tags_name_check", sql`length(btrim(${t.name})) between 1 and 50`),
  ],
);

/** A field on a custom object (stored in custom_objects.fields; same types as contact custom fields). */
export type CustomObjectField = { key: string; label: string; type: string; options: string[] };

/**
 * Custom objects (docs/CONTACTS.md "Custom objects"): record types an account defines itself, like GoHighLevel's
 * custom objects (Properties, Vehicles, Policies…). Each has a name field and its own fields; records link to contacts.
 * Admins define them; records follow the contacts permissions.
 */
export const customObjects = pgTable(
  "custom_objects",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    /** Stable key for merge fields and the MCP connector ("property"). */
    key: text("key").notNull(),
    name: text("name").notNull(),
    pluralName: text("plural_name").notNull(),
    description: text("description"),
    /** The label of every record's name ("Address", "Registration number"). */
    primaryLabel: text("primary_label").notNull().default("Name"),
    fields: jsonb("fields").$type<CustomObjectField[]>().notNull().default([]),
    ...timestamps,
  },
  (t) => [
    foreignKey({
      name: "custom_objects_sub_account_fk",
      columns: [t.subAccountId, t.agencyId],
      foreignColumns: [subAccounts.id, subAccounts.agencyId],
    }).onDelete("cascade"),
    unique("custom_objects_id_sub_account_key").on(t.id, t.subAccountId),
    unique("custom_objects_key_unique").on(t.subAccountId, t.key),
    uniqueIndex("custom_objects_name_key").on(t.subAccountId, sql`lower(btrim(${t.name}))`),
    check("custom_objects_key_check", sql`${t.key} ~ '^[a-z][a-z0-9_]{0,39}$'`),
    check("custom_objects_name_check", sql`length(btrim(${t.name})) between 1 and 40 and length(btrim(${t.pluralName})) between 1 and 40`),
    check("custom_objects_primary_label_check", sql`length(btrim(${t.primaryLabel})) between 1 and 40`),
    check("custom_objects_description_check", sql`length(${t.description}) <= 500`),
    check("custom_objects_fields_check", sql`jsonb_typeof(${t.fields}) = 'array' and jsonb_array_length(${t.fields}) <= 50`),
  ],
);

/** One record of a custom object: its name and field values (under each field's key). */
export const customObjectRecords = pgTable(
  "custom_object_records",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    objectId: uuid("object_id").notNull(),
    name: text("name").notNull(),
    values: jsonb("values").$type<Record<string, unknown>>().notNull().default({}),
    ownerUserId: uuid("owner_user_id").references(() => profiles.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [
    foreignKey({
      name: "custom_object_records_sub_account_fk",
      columns: [t.subAccountId, t.agencyId],
      foreignColumns: [subAccounts.id, subAccounts.agencyId],
    }).onDelete("cascade"),
    foreignKey({
      name: "custom_object_records_object_fk",
      columns: [t.objectId, t.subAccountId],
      foreignColumns: [customObjects.id, customObjects.subAccountId],
    }).onDelete("cascade"),
    unique("custom_object_records_id_sub_account_key").on(t.id, t.subAccountId),
    index("custom_object_records_object_idx").on(t.objectId, sql`lower(${t.name})`),
    check("custom_object_records_name_check", sql`length(btrim(${t.name})) between 1 and 200`),
    check("custom_object_records_values_check", sql`jsonb_typeof(${t.values}) = 'object'`),
  ],
);

/** Which contacts a custom object record is linked to (many to many). */
export const customObjectRecordContacts = pgTable(
  "custom_object_record_contacts",
  {
    ...tenantColumns,
    recordId: uuid("record_id").notNull(),
    contactId: uuid("contact_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: "custom_object_record_contacts_pkey", columns: [t.recordId, t.contactId] }),
    foreignKey({
      name: "custom_object_record_contacts_sub_account_fk",
      columns: [t.subAccountId, t.agencyId],
      foreignColumns: [subAccounts.id, subAccounts.agencyId],
    }).onDelete("cascade"),
    foreignKey({
      name: "custom_object_record_contacts_record_fk",
      columns: [t.recordId, t.subAccountId],
      foreignColumns: [customObjectRecords.id, customObjectRecords.subAccountId],
    }).onDelete("cascade"),
    foreignKey({
      name: "custom_object_record_contacts_contact_fk",
      columns: [t.contactId, t.subAccountId],
      foreignColumns: [contacts.id, contacts.subAccountId],
    }).onDelete("cascade"),
    index("custom_object_record_contacts_contact_idx").on(t.contactId),
  ],
);

/** Which deals a custom object record is linked to (many to many; GoHighLevel's associations). */
export const customObjectRecordDeals = pgTable(
  "custom_object_record_deals",
  {
    ...tenantColumns,
    recordId: uuid("record_id").notNull(),
    opportunityId: uuid("opportunity_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: "custom_object_record_deals_pkey", columns: [t.recordId, t.opportunityId] }),
    foreignKey({
      name: "custom_object_record_deals_sub_account_fk",
      columns: [t.subAccountId, t.agencyId],
      foreignColumns: [subAccounts.id, subAccounts.agencyId],
    }).onDelete("cascade"),
    foreignKey({
      name: "custom_object_record_deals_record_fk",
      columns: [t.recordId, t.subAccountId],
      foreignColumns: [customObjectRecords.id, customObjectRecords.subAccountId],
    }).onDelete("cascade"),
    foreignKey({
      name: "custom_object_record_deals_deal_fk",
      columns: [t.opportunityId, t.subAccountId],
      foreignColumns: [opportunities.id, opportunities.subAccountId],
    }).onDelete("cascade"),
    index("custom_object_record_deals_deal_idx").on(t.opportunityId),
  ],
);

/** Which companies a custom object record is linked to (many to many). */
export const customObjectRecordCompanies = pgTable(
  "custom_object_record_companies",
  {
    ...tenantColumns,
    recordId: uuid("record_id").notNull(),
    companyId: uuid("company_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: "custom_object_record_companies_pkey", columns: [t.recordId, t.companyId] }),
    foreignKey({
      name: "custom_object_record_companies_sub_account_fk",
      columns: [t.subAccountId, t.agencyId],
      foreignColumns: [subAccounts.id, subAccounts.agencyId],
    }).onDelete("cascade"),
    foreignKey({
      name: "custom_object_record_companies_record_fk",
      columns: [t.recordId, t.subAccountId],
      foreignColumns: [customObjectRecords.id, customObjectRecords.subAccountId],
    }).onDelete("cascade"),
    foreignKey({
      name: "custom_object_record_companies_company_fk",
      columns: [t.companyId, t.subAccountId],
      foreignColumns: [companies.id, companies.subAccountId],
    }).onDelete("cascade"),
    index("custom_object_record_companies_company_idx").on(t.companyId),
  ],
);
