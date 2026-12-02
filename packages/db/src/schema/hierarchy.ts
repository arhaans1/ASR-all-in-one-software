import { sql } from "drizzle-orm";
import { boolean, check, foreignKey, index, integer, pgTable, primaryKey, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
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

/** System roles (agency_id null, is_system) and agency custom roles (cloned from a system role). */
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
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("roles_level_check", sql`${t.level} in ('platform', 'agency', 'sub_account')`),
    check("roles_system_check", sql`(${t.isSystem} and ${t.agencyId} is null and ${t.key} is not null) or (not ${t.isSystem} and ${t.agencyId} is not null)`),
    foreignKey({ name: "roles_cloned_from_fk", columns: [t.clonedFrom], foreignColumns: [t.id] }).onDelete("set null"),
    index("roles_agency_idx").on(t.agencyId),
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
    check("memberships_status_check", sql`${t.status} in ('active', 'suspended')`),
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
