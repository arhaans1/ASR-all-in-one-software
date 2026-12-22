import { sql } from "drizzle-orm";
import { bigint, boolean, check, foreignKey, index, integer, jsonb, pgTable, primaryKey, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { contacts } from "./crm";
import { agencies, profiles, subAccounts } from "./tenancy";

/**
 * Roles and permissions (see docs/HIERARCHY.md). The catalog and the system roles are seeded from
 * @asr/core permissions-catalog; app.can(sub_account_id, key) answers "may the signed-in user do
 * this here". Memberships say who has which role where: agency-wide (sub_account_id null) or in
 * one sub-account, with a data scope.
 */

export const permissions = pgTable(
  "permissions",
  {
    key: text("key").primaryKey(),
    module: text("module").notNull(),
    level: text("level").notNull(),
    label: text("label").notNull(),
    isSensitive: boolean("is_sensitive").notNull().default(false),
    superadminOnly: boolean("superadmin_only").notNull().default(false),
  },
  (t) => [check("permissions_level_check", sql`${t.level} in ('platform', 'agency', 'sub_account')`)],
);

/**
 * System roles (agency_id null, is_system), agency custom roles (cloned from a system role) and a client account's
 * own roles (sub_account_id set, level sub_account). data_scope is the records setting a role fills in.
 */
export const roles = pgTable(
  "roles",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** System roles only: their stable key, e.g. "agency_owner". */
    key: text("key").unique(),
    level: text("level").notNull(),
    agencyId: uuid("agency_id").references(() => agencies.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    isSystem: boolean("is_system").notNull().default(false),
    clonedFrom: uuid("cloned_from"),
    rank: integer("rank").notNull().default(0),
    subAccountId: uuid("sub_account_id"),
    dataScope: text("data_scope"),
    /** A client account's copy of one of the agency's client roles (app.set_role_default). */
    pushedFrom: uuid("pushed_from"),
    /** Agency client roles copied into every client account, including new ones. */
    pushDefault: boolean("push_default").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("roles_level_check", sql`${t.level} in ('platform', 'agency', 'sub_account')`),
    check("roles_system_check", sql`(${t.isSystem} and ${t.agencyId} is null and ${t.key} is not null) or (not ${t.isSystem} and ${t.agencyId} is not null)`),
    foreignKey({ name: "roles_cloned_from_fk", columns: [t.clonedFrom], foreignColumns: [t.id] }).onDelete("set null"),
    foreignKey({ name: "roles_pushed_from_fk", columns: [t.pushedFrom], foreignColumns: [t.id] }).onDelete("set null"),
    foreignKey({ name: "roles_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    check("roles_sub_account_check", sql`${t.subAccountId} is null or (${t.level} = 'sub_account' and not ${t.isSystem})`),
    check("roles_data_scope_check", sql`${t.dataScope} is null or ${t.dataScope} in ('all', 'team', 'assigned')`),
    index("roles_agency_idx").on(t.agencyId),
    index("roles_sub_account_idx").on(t.subAccountId),
    unique("roles_pushed_copy_key").on(t.pushedFrom, t.subAccountId),
  ],
);

export const rolePermissions = pgTable(
  "role_permissions",
  {
    roleId: uuid("role_id")
      .notNull()
      .references(() => roles.id, { onDelete: "cascade" }),
    permissionKey: text("permission_key")
      .notNull()
      .references(() => permissions.key, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.roleId, t.permissionKey] })],
);

/** Who holds which role where. Agency-wide when sub_account_id is null; one row per sub-account otherwise. */
export const memberships = pgTable(
  "memberships",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => profiles.id, { onDelete: "cascade" }),
    agencyId: uuid("agency_id")
      .notNull()
      .references(() => agencies.id, { onDelete: "cascade" }),
    subAccountId: uuid("sub_account_id"),
    roleId: uuid("role_id")
      .notNull()
      .references(() => roles.id, { onDelete: "restrict" }),
    dataScope: text("data_scope").notNull().default("all"),
    status: text("status").notNull().default("active"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "memberships_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    unique("memberships_user_place_key").on(t.userId, t.agencyId, t.subAccountId).nullsNotDistinct(),
    check("memberships_scope_check", sql`${t.dataScope} in ('all', 'team', 'assigned')`),
    check("memberships_status_check", sql`${t.status} in ('active', 'suspended', 'archived')`),
    index("memberships_user_idx").on(t.userId),
    index("memberships_sub_account_idx").on(t.subAccountId),
    index("memberships_agency_idx").on(t.agencyId),
  ],
);

/** Per-membership exceptions to the role: allow or deny one permission. Deny wins. */
export const membershipOverrides = pgTable(
  "membership_overrides",
  {
    membershipId: uuid("membership_id")
      .notNull()
      .references(() => memberships.id, { onDelete: "cascade" }),
    permissionKey: text("permission_key")
      .notNull()
      .references(() => permissions.key, { onDelete: "cascade" }),
    effect: text("effect").notNull(),
  },
  (t) => [primaryKey({ columns: [t.membershipId, t.permissionKey] }), check("membership_overrides_effect_check", sql`${t.effect} in ('allow', 'deny')`)],
);

/** Super-admin-only permissions the platform owner has switched on for an agency. */
export const agencySuperadminKeys = pgTable(
  "agency_superadmin_keys",
  {
    agencyId: uuid("agency_id")
      .notNull()
      .references(() => agencies.id, { onDelete: "cascade" }),
    permissionKey: text("permission_key")
      .notNull()
      .references(() => permissions.key, { onDelete: "cascade" }),
    enabledBy: uuid("enabled_by").references(() => profiles.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.agencyId, t.permissionKey] })],
);

/**
 * An agency's own version of a system role (docs/HIERARCHY.md "Editing system roles"). With a row here, the role's keys
 * in this agency are `permissions` instead of the built-in `role_permissions`; deleting the row is "Reset to default".
 * `basePermissions`: the built-in keys the agency has seen, so keys added to the built-in role by a later update show
 * as new until they're added or dismissed. Written only through app.save_system_role / app.reset_system_role.
 */
export const agencyRoleEdits = pgTable(
  "agency_role_edits",
  {
    agencyId: uuid("agency_id")
      .notNull()
      .references(() => agencies.id, { onDelete: "cascade" }),
    roleId: uuid("role_id")
      .notNull()
      .references(() => roles.id, { onDelete: "cascade" }),
    permissions: text("permissions").array().notNull(),
    basePermissions: text("base_permissions").array().notNull(),
    updatedBy: uuid("updated_by").references(() => profiles.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.agencyId, t.roleId] }), index("agency_role_edits_role_idx").on(t.roleId)],
);

/** Teams inside a client account, for the "team" data scope. */
export const teams = pgTable(
  "teams",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    agencyId: uuid("agency_id").notNull(),
    subAccountId: uuid("sub_account_id").notNull(),
    name: text("name").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "teams_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    unique("teams_id_sub_account_key").on(t.id, t.subAccountId),
    unique("teams_name_key").on(t.subAccountId, t.name),
  ],
);

export const teamMembers = pgTable(
  "team_members",
  {
    teamId: uuid("team_id").notNull(),
    agencyId: uuid("agency_id").notNull(),
    subAccountId: uuid("sub_account_id").notNull(),
    userId: uuid("user_id")
      .notNull()
      .references(() => profiles.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.teamId, t.userId] }),
    foreignKey({ name: "team_members_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    foreignKey({ name: "team_members_team_fk", columns: [t.teamId, t.subAccountId], foreignColumns: [teams.id, teams.subAccountId] }).onDelete("cascade"),
    index("team_members_user_idx").on(t.userId),
  ],
);

/** People a contact is assigned to besides its owner (contacts.owner_user_id), for the "assigned" data scope. */
export const contactAssignees = pgTable(
  "contact_assignees",
  {
    contactId: uuid("contact_id").notNull(),
    agencyId: uuid("agency_id").notNull(),
    subAccountId: uuid("sub_account_id").notNull(),
    userId: uuid("user_id")
      .notNull()
      .references(() => profiles.id, { onDelete: "cascade" }),
    assignmentRole: text("assignment_role").notNull().default("assignee"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.contactId, t.userId] }),
    foreignKey({ name: "contact_assignees_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    foreignKey({ name: "contact_assignees_contact_fk", columns: [t.contactId, t.subAccountId], foreignColumns: [contacts.id, contacts.subAccountId] }).onDelete("cascade"),
    index("contact_assignees_user_idx").on(t.userId, t.subAccountId),
  ],
);

// ── Plans and features (phase 3) ─────────────────────────────────────────────────────────

/** Features a plan can switch (seeded from @asr/core permissions-catalog FEATURES). */
export const features = pgTable(
  "features",
  {
    key: text("key").primaryKey(),
    label: text("label").notNull(),
    /** The permission module ("contacts") or single key ("conversations.whatsapp_qr") it gates. */
    gates: text("gates").notNull(),
    defaultState: text("default_state").notNull().default("enabled"),
  },
  (t) => [check("features_state_check", sql`${t.defaultState} in ('enabled', 'locked', 'hidden')`)],
);

/** Platform plans for agencies (agency_id null, key set) and agencies' plans for their clients. */
export const plans = pgTable(
  "plans",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    key: text("key").unique(),
    level: text("level").notNull(),
    agencyId: uuid("agency_id").references(() => agencies.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    price: integer("price").notNull().default(0),
    currency: text("currency").notNull().default("INR"),
    interval: text("interval").notNull().default("month"),
    /** Client plans: the snapshot loaded into accounts created on this plan (checkout, onboarding). */
    snapshotId: uuid("snapshot_id"),
    /** Client plans: the most Library and contact files an account on this plan can keep, in bytes. Null: no limit. Set with app.set_plan_storage_limit. */
    storageLimitBytes: bigint("storage_limit_bytes", { mode: "number" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("plans_level_check", sql`${t.level} in ('agency', 'sub_account')`),
    check("plans_owner_check", sql`(${t.level} = 'agency' and ${t.agencyId} is null) or (${t.level} = 'sub_account' and ${t.agencyId} is not null)`),
    check("plans_interval_check", sql`${t.interval} in ('month', 'year', 'one_time')`),
    check("plans_storage_limit_check", sql`${t.storageLimitBytes} is null or ${t.storageLimitBytes} > 0`),
    index("plans_agency_idx").on(t.agencyId),
  ],
);

export const planFeatures = pgTable(
  "plan_features",
  {
    planId: uuid("plan_id")
      .notNull()
      .references(() => plans.id, { onDelete: "cascade" }),
    featureKey: text("feature_key")
      .notNull()
      .references(() => features.key, { onDelete: "cascade" }),
    state: text("state").notNull(),
    limits: jsonb("limits").$type<Record<string, unknown>>().notNull().default({}),
  },
  (t) => [primaryKey({ columns: [t.planId, t.featureKey] }), check("plan_features_state_check", sql`${t.state} in ('enabled', 'locked', 'hidden')`)],
);

/** The platform owner's per-agency changes to its entitlements. */
export const agencyFeatureOverrides = pgTable(
  "agency_feature_overrides",
  {
    agencyId: uuid("agency_id")
      .notNull()
      .references(() => agencies.id, { onDelete: "cascade" }),
    featureKey: text("feature_key")
      .notNull()
      .references(() => features.key, { onDelete: "cascade" }),
    state: text("state").notNull(),
    setBy: uuid("set_by").references(() => profiles.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.agencyId, t.featureKey] }), check("agency_feature_overrides_state_check", sql`${t.state} in ('enabled', 'locked', 'hidden')`)],
);

/** The agency's per-client-account changes (never above the agency's entitlement). */
export const subAccountFeatures = pgTable(
  "sub_account_features",
  {
    agencyId: uuid("agency_id").notNull(),
    subAccountId: uuid("sub_account_id").notNull(),
    featureKey: text("feature_key")
      .notNull()
      .references(() => features.key, { onDelete: "cascade" }),
    state: text("state").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.subAccountId, t.featureKey] }),
    foreignKey({ name: "sub_account_features_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    check("sub_account_features_state_check", sql`${t.state} in ('enabled', 'locked', 'hidden')`),
  ],
);

/**
 * Phase 4: snapshots (v1). A frozen copy of selected assets from one client account (custom fields
 * and values, pipelines, forms, pages, funnels, workflows) that onboarding loads into a new account,
 * as drafts with fresh ids. Never contacts, conversations, payments or integrations.
 */
export const snapshots = pgTable(
  "snapshots",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    agencyId: uuid("agency_id")
      .notNull()
      .references(() => agencies.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    description: text("description"),
    sourceSubAccountId: uuid("source_sub_account_id").references(() => subAccounts.id, { onDelete: "set null" }),
    /** { "<table>": [row, ...] } as captured. */
    contents: jsonb("contents").$type<Record<string, Record<string, unknown>[]>>().notNull().default({}),
    counts: jsonb("counts").$type<Record<string, number>>().notNull().default({}),
    /** Deleting is a soft delete (app.delete_snapshot). */
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    /** Goes up by one each time the template is refreshed from its source account (app.refresh_snapshot). */
    version: integer("version").notNull().default(1),
    refreshedAt: timestamp("refreshed_at", { withTimezone: true }),
    /** Share link (docs/HIERARCHY.md "Share links"): another agency with the link imports a copy. Null = not shared. */
    shareToken: text("share_token"),
    sharedAt: timestamp("shared_at", { withTimezone: true }),
    /** Imported from another agency's share link: that template's name and agency, for the list. */
    importedFrom: text("imported_from"),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique("snapshots_name_key").on(t.agencyId, t.name), index("snapshots_agency_idx").on(t.agencyId), unique("snapshots_share_token_key").on(t.shareToken)],
);

/**
 * Which rows in a client account were copied from which template rows (docs/HIERARCHY.md "Pushing updates"), so a
 * template can push updates to the accounts made or loaded from it. copy_hash is the copy's content when it was copied
 * or last updated by a push: a copy whose content no longer matches was changed in the account and is left alone.
 * Written only by the template functions (app.sync_snapshot_internal); read by people who manage templates.
 */
export const snapshotCopies = pgTable(
  "snapshot_copies",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    agencyId: uuid("agency_id").notNull(),
    subAccountId: uuid("sub_account_id").notNull(),
    snapshotId: uuid("snapshot_id")
      .notNull()
      .references(() => snapshots.id, { onDelete: "cascade" }),
    /** The table: custom_field_definitions, custom_values, pipelines, pipeline_stages, forms, pages, workflows, funnels or funnel_steps. */
    kind: text("kind").notNull(),
    /** The row's id in the template (the source account's row). */
    sourceId: uuid("source_id").notNull(),
    /** The copy's id in this account. */
    copyId: uuid("copy_id").notNull(),
    copyHash: text("copy_hash").notNull(),
    /** The template's version when this copy was made or last updated. */
    version: integer("version").notNull(),
    copiedAt: timestamp("copied_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "snapshot_copies_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    unique("snapshot_copies_source_key").on(t.subAccountId, t.snapshotId, t.kind, t.sourceId),
    index("snapshot_copies_snapshot_idx").on(t.snapshotId),
    check(
      "snapshot_copies_kind_check",
      sql`${t.kind} in ('custom_field_definitions', 'custom_values', 'pipelines', 'pipeline_stages', 'products', 'calendars', 'forms', 'pages', 'workflows', 'funnels', 'funnel_steps')`,
    ),
  ],
);

/**
 * Phase 4: every client account onboarding (manual, from a snapshot, after a paid checkout), so
 * checkout is idempotent (source + source_ref) and duplicates or failures show on the agency
 * dashboard instead of creating a second account.
 */
export const clientOnboardings = pgTable(
  "client_onboardings",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    agencyId: uuid("agency_id")
      .notNull()
      .references(() => agencies.id, { onDelete: "cascade" }),
    subAccountId: uuid("sub_account_id").references(() => subAccounts.id, { onDelete: "set null" }),
    source: text("source").notNull(),
    /** Checkout: the order id. Manual: a fresh id. */
    sourceRef: text("source_ref").notNull(),
    ownerEmail: text("owner_email"),
    ownerName: text("owner_name"),
    planId: uuid("plan_id").references(() => plans.id, { onDelete: "set null" }),
    snapshotId: uuid("snapshot_id").references(() => snapshots.id, { onDelete: "set null" }),
    /** created | duplicate | failed | attached (a client plan paid for an existing account: no new account, no invite). */
    status: text("status").notNull(),
    note: text("note"),
    invitationId: uuid("invitation_id"),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("client_onboardings_source_key").on(t.agencyId, t.source, t.sourceRef),
    check("client_onboardings_source_check", sql`${t.source} in ('manual', 'snapshot', 'checkout')`),
    check("client_onboardings_status_check", sql`${t.status} in ('created', 'duplicate', 'failed', 'attached')`),
    index("client_onboardings_agency_idx").on(t.agencyId, t.createdAt.desc()),
  ],
);

/** Phase 4: a client asked for a locked feature ("Request upgrade"); shown to the agency. */
export const upgradeRequests = pgTable(
  "upgrade_requests",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    agencyId: uuid("agency_id").notNull(),
    subAccountId: uuid("sub_account_id").notNull(),
    featureKey: text("feature_key")
      .notNull()
      .references(() => features.key, { onDelete: "cascade" }),
    requestedBy: uuid("requested_by").references(() => profiles.id, { onDelete: "set null" }),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "upgrade_requests_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    index("upgrade_requests_agency_idx").on(t.agencyId, t.createdAt.desc()),
  ],
);

/**
 * Phase 5: "log in as". Someone with users.impersonate works as a lower-ranked user in a client
 * account for up to an hour. Requests run as the target (they can do only what the target can);
 * every write is audited with the real person in impersonator_user_id.
 */
export const impersonationSessions = pgTable(
  "impersonation_sessions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    agencyId: uuid("agency_id").notNull(),
    subAccountId: uuid("sub_account_id").notNull(),
    impersonatorUserId: uuid("impersonator_user_id")
      .notNull()
      .references(() => profiles.id, { onDelete: "cascade" }),
    targetUserId: uuid("target_user_id")
      .notNull()
      .references(() => profiles.id, { onDelete: "cascade" }),
    reason: text("reason"),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    endedReason: text("ended_reason"),
  },
  (t) => [
    foreignKey({ name: "impersonation_sessions_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    index("impersonation_sessions_agency_idx").on(t.agencyId, t.startedAt.desc()),
  ],
);

/**
 * Phase 5: support grants. Platform staff see an agency's (or one client account's) data only
 * while the agency has granted it: named person, expiry, optional reason, extend, revoke.
 */
export const supportGrants = pgTable(
  "support_grants",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    agencyId: uuid("agency_id")
      .notNull()
      .references(() => agencies.id, { onDelete: "cascade" }),
    /** null: the whole agency. */
    subAccountId: uuid("sub_account_id"),
    platformUserId: uuid("platform_user_id")
      .notNull()
      .references(() => profiles.id, { onDelete: "cascade" }),
    reason: text("reason"),
    grantedBy: uuid("granted_by").references(() => profiles.id, { onDelete: "set null" }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    revokedBy: uuid("revoked_by").references(() => profiles.id, { onDelete: "set null" }),
    /** grant: given by the agency. owner_visit: the platform owner opened the account (app.owner_open). */
    kind: text("kind").notNull().default("grant"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("support_grants_kind_check", sql`${t.kind} in ('grant', 'owner_visit')`),
    foreignKey({ name: "support_grants_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    index("support_grants_agency_idx").on(t.agencyId, t.createdAt.desc()),
    index("support_grants_user_idx").on(t.platformUserId),
  ],
);
