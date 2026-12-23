import { sql } from "drizzle-orm";
import { type AnyPgColumn, boolean, check, foreignKey, index, integer, jsonb, pgTable, primaryKey, text, timestamp, unique, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { communities, communityChannels } from "./community";
import { contacts } from "./crm";
import { courses, portals } from "./courses";
import { orders, products, subscriptions } from "./payments";
import { profiles, subAccounts } from "./tenancy";

/**
 * Community Phase 1 (docs/COMMUNITY.md "Tiers", "Channels", "Locked groups", "Upgrade pages", "Sidebar", and
 * docs/PORTAL-THEME.md "Drafts"): membership tiers, channel reads and mutes, upgrade pages, sidebar links and the
 * portal's unpublished changes. Policies, triggers and functions are in the custom migration next to this one.
 */

const tenantColumns = {
  agencyId: uuid("agency_id").notNull(),
  subAccountId: uuid("sub_account_id").notNull(),
};
const timestamps = {
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
};
const subFk = (name: string, t: { subAccountId: AnyPgColumn; agencyId: AnyPgColumn }) =>
  foreignKey({ name, columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade");

/**
 * A membership tier of one portal (Basic, Pro, VIP…). rank 1 is the lowest; a higher tier includes everything the
 * lower ones grant. Ranks are unique per portal (a deferrable key in the custom migration, so reordering swaps them).
 */
export const communityTiers = pgTable(
  "community_tiers",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    portalId: uuid("portal_id").notNull(),
    name: text("name").notNull(),
    rank: integer("rank").notNull(),
    /** The badge next to members' names; the tier's name when empty. */
    badgeLabel: text("badge_label"),
    badgeColor: text("badge_color"),
    /** A Lucide icon name or one emoji. */
    badgeIcon: text("badge_icon"),
    badgeImageUrl: text("badge_image_url"),
    description: text("description"),
    ...timestamps,
  },
  (t) => [
    subFk("community_tiers_sub_account_fk", t),
    foreignKey({ name: "community_tiers_portal_fk", columns: [t.portalId, t.subAccountId], foreignColumns: [portals.id, portals.subAccountId] }).onDelete("cascade"),
    unique("community_tiers_id_sub_account_key").on(t.id, t.subAccountId),
    unique("community_tiers_id_portal_key").on(t.id, t.portalId),
    check("community_tiers_name_check", sql`char_length(btrim(${t.name})) between 1 and 60`),
    check("community_tiers_rank_check", sql`${t.rank} between 1 and 100`),
    check("community_tiers_badge_label_check", sql`${t.badgeLabel} is null or char_length(${t.badgeLabel}) <= 24`),
    check("community_tiers_badge_color_check", sql`${t.badgeColor} is null or ${t.badgeColor} ~ '^#[0-9a-f]{6}$'`),
    check("community_tiers_badge_icon_check", sql`${t.badgeIcon} is null or char_length(${t.badgeIcon}) between 1 and 40`),
    check("community_tiers_badge_image_check", sql`${t.badgeImageUrl} is null or (${t.badgeImageUrl} ~ '^https://[^[:space:]"<>]+$' and length(${t.badgeImageUrl}) <= 1000)`),
    check("community_tiers_description_check", sql`${t.description} is null or char_length(${t.description}) <= 500`),
    index("community_tiers_portal_idx").on(t.portalId),
  ],
);

/** The groups a tier opens (and every higher tier). Same portal as the tier (checked by a trigger). */
export const communityTierGroups = pgTable(
  "community_tier_groups",
  {
    ...tenantColumns,
    tierId: uuid("tier_id").notNull(),
    communityId: uuid("community_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: "community_tier_groups_pkey", columns: [t.tierId, t.communityId] }),
    subFk("community_tier_groups_sub_account_fk", t),
    foreignKey({ name: "community_tier_groups_tier_fk", columns: [t.tierId, t.subAccountId], foreignColumns: [communityTiers.id, communityTiers.subAccountId] }).onDelete("cascade"),
    foreignKey({ name: "community_tier_groups_community_fk", columns: [t.communityId, t.subAccountId], foreignColumns: [communities.id, communities.subAccountId] }).onDelete("cascade"),
    index("community_tier_groups_community_idx").on(t.communityId),
  ],
);

/** The courses a tier opens (and every higher tier). Same portal as the tier (checked by a trigger). */
export const communityTierCourses = pgTable(
  "community_tier_courses",
  {
    ...tenantColumns,
    tierId: uuid("tier_id").notNull(),
    courseId: uuid("course_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: "community_tier_courses_pkey", columns: [t.tierId, t.courseId] }),
    subFk("community_tier_courses_sub_account_fk", t),
    foreignKey({ name: "community_tier_courses_tier_fk", columns: [t.tierId, t.subAccountId], foreignColumns: [communityTiers.id, communityTiers.subAccountId] }).onDelete("cascade"),
    foreignKey({ name: "community_tier_courses_course_fk", columns: [t.courseId, t.subAccountId], foreignColumns: [courses.id, courses.subAccountId] }).onDelete("cascade"),
    index("community_tier_courses_course_idx").on(t.courseId),
  ],
);

/**
 * A member's tier in a portal, with where it came from. Their effective tier is the highest-ranked active one (a
 * subscription's only while its access isn't paused for a failed payment). Revoked rows stay as history.
 */
export const communityMemberTiers = pgTable(
  "community_member_tiers",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    portalId: uuid("portal_id").notNull(),
    contactId: uuid("contact_id").notNull(),
    tierId: uuid("tier_id").notNull(),
    source: text("source").notNull().default("manual"),
    orderId: uuid("order_id"),
    subscriptionId: uuid("subscription_id"),
    status: text("status").notNull().default("active"),
    grantedAt: timestamp("granted_at", { withTimezone: true }).notNull().defaultNow(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    grantedBy: uuid("granted_by").references(() => profiles.id, { onDelete: "set null" }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // Foreign keys no other index starts with (migration 1506).
    index("community_member_tiers_contact_fk_idx").on(t.contactId),
    index("community_member_tiers_sub_account_idx").on(t.subAccountId),
    subFk("community_member_tiers_sub_account_fk", t),
    foreignKey({ name: "community_member_tiers_tier_fk", columns: [t.tierId, t.portalId], foreignColumns: [communityTiers.id, communityTiers.portalId] }).onDelete("cascade"),
    foreignKey({ name: "community_member_tiers_portal_fk", columns: [t.portalId, t.subAccountId], foreignColumns: [portals.id, portals.subAccountId] }).onDelete("cascade"),
    foreignKey({ name: "community_member_tiers_contact_fk", columns: [t.contactId, t.subAccountId], foreignColumns: [contacts.id, contacts.subAccountId] }).onDelete("cascade"),
    foreignKey({ name: "community_member_tiers_order_fk", columns: [t.orderId], foreignColumns: [orders.id] }).onDelete("set null"),
    foreignKey({ name: "community_member_tiers_subscription_fk", columns: [t.subscriptionId], foreignColumns: [subscriptions.id] }).onDelete("set null"),
    check("community_member_tiers_source_check", sql`${t.source} in ('payment', 'manual', 'automation', 'subscription')`),
    check("community_member_tiers_status_check", sql`${t.status} in ('active', 'revoked')`),
    index("community_member_tiers_contact_idx").on(t.portalId, t.contactId),
    index("community_member_tiers_order_idx").on(t.orderId),
    index("community_member_tiers_subscription_idx").on(t.subscriptionId),
    index("community_member_tiers_tier_idx").on(t.tierId),
  ],
);

/** Buying this product gives the member this tier (one tier per product). */
export const productTierAccess = pgTable(
  "product_tier_access",
  {
    productId: uuid("product_id").primaryKey(),
    ...tenantColumns,
    tierId: uuid("tier_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    subFk("product_tier_access_sub_account_fk", t),
    foreignKey({ name: "product_tier_access_product_fk", columns: [t.productId, t.subAccountId], foreignColumns: [products.id, products.subAccountId] }).onDelete("cascade"),
    foreignKey({ name: "product_tier_access_tier_fk", columns: [t.tierId, t.subAccountId], foreignColumns: [communityTiers.id, communityTiers.subAccountId] }).onDelete("cascade"),
    index("product_tier_access_tier_idx").on(t.tierId),
  ],
);

/** When a member last opened a channel: posts by others after it count as unread. */
export const communityChannelReads = pgTable(
  "community_channel_reads",
  {
    ...tenantColumns,
    contactId: uuid("contact_id").notNull(),
    channelId: uuid("channel_id").notNull(),
    lastReadAt: timestamp("last_read_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: "community_channel_reads_pkey", columns: [t.contactId, t.channelId] }),
    subFk("community_channel_reads_sub_account_fk", t),
    foreignKey({ name: "community_channel_reads_contact_fk", columns: [t.contactId, t.subAccountId], foreignColumns: [contacts.id, contacts.subAccountId] }).onDelete("cascade"),
    foreignKey({ name: "community_channel_reads_channel_fk", columns: [t.channelId], foreignColumns: [communityChannels.id] }).onDelete("cascade"),
    index("community_channel_reads_channel_idx").on(t.channelId),
  ],
);

/** A member muted a channel: no unread badge for it. */
export const communityChannelMutes = pgTable(
  "community_channel_mutes",
  {
    ...tenantColumns,
    contactId: uuid("contact_id").notNull(),
    channelId: uuid("channel_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: "community_channel_mutes_pkey", columns: [t.contactId, t.channelId] }),
    subFk("community_channel_mutes_sub_account_fk", t),
    foreignKey({ name: "community_channel_mutes_contact_fk", columns: [t.contactId, t.subAccountId], foreignColumns: [contacts.id, contacts.subAccountId] }).onDelete("cascade"),
    foreignKey({ name: "community_channel_mutes_channel_fk", columns: [t.channelId], foreignColumns: [communityChannels.id] }).onDelete("cascade"),
    index("community_channel_mutes_channel_idx").on(t.channelId),
  ],
);

/**
 * The page a locked group opens (docs/COMMUNITY.md "Upgrade pages"): sections and one call to action, plus optional
 * sanitized HTML and CSS. community_id null: the portal's default for groups without their own. Its unpublished
 * version is a portal_drafts row.
 */
export const communityUpgradePages = pgTable(
  "community_upgrade_pages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    portalId: uuid("portal_id").notNull(),
    communityId: uuid("community_id"),
    content: jsonb("content").notNull().default(sql`'{}'::jsonb`),
    html: text("html"),
    css: text("css"),
    updatedBy: uuid("updated_by").references(() => profiles.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [
    subFk("community_upgrade_pages_sub_account_fk", t),
    foreignKey({ name: "community_upgrade_pages_portal_fk", columns: [t.portalId, t.subAccountId], foreignColumns: [portals.id, portals.subAccountId] }).onDelete("cascade"),
    foreignKey({ name: "community_upgrade_pages_community_fk", columns: [t.communityId, t.subAccountId], foreignColumns: [communities.id, communities.subAccountId] }).onDelete("cascade"),
    uniqueIndex("community_upgrade_pages_community_key").on(t.communityId).where(sql`community_id is not null`),
    uniqueIndex("community_upgrade_pages_portal_default_key").on(t.portalId).where(sql`community_id is null`),
    check("community_upgrade_pages_content_check", sql`jsonb_typeof(${t.content}) = 'object' and length(${t.content}::text) <= 100000`),
    check("community_upgrade_pages_html_check", sql`${t.html} is null or length(${t.html}) <= 100000`),
    check("community_upgrade_pages_css_check", sql`${t.css} is null or length(${t.css}) <= 50000`),
  ],
);

/** Links in the portal's left sidebar (docs/COMMUNITY.md "Sidebar"), in order. */
export const portalSidebarLinks = pgTable(
  "portal_sidebar_links",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    portalId: uuid("portal_id").notNull(),
    label: text("label").notNull(),
    /** https://… or a path inside the portal (/learning, /groups/<id>). */
    url: text("url").notNull(),
    /** A Lucide icon name or one emoji. */
    icon: text("icon"),
    position: integer("position").notNull().default(0),
    openInNewTab: boolean("open_in_new_tab").notNull().default(false),
    ...timestamps,
  },
  (t) => [
    subFk("portal_sidebar_links_sub_account_fk", t),
    foreignKey({ name: "portal_sidebar_links_portal_fk", columns: [t.portalId, t.subAccountId], foreignColumns: [portals.id, portals.subAccountId] }).onDelete("cascade"),
    check("portal_sidebar_links_label_check", sql`char_length(btrim(${t.label})) between 1 and 40`),
    check("portal_sidebar_links_url_check", sql`(${t.url} ~ '^https://[^[:space:]"<>]+$' or ${t.url} ~ '^/[A-Za-z0-9/_?=&.%-]*$') and length(${t.url}) <= 1000`),
    check("portal_sidebar_links_icon_check", sql`${t.icon} is null or char_length(${t.icon}) between 1 and 40`),
    index("portal_sidebar_links_portal_idx").on(t.portalId, t.position),
  ],
);

/**
 * A portal's unpublished structural changes (docs/PORTAL-THEME.md "Drafts"): one row per item, `value` holding the
 * whole new state of it ('theme', 'menu_tabs', 'sidebar_links', 'sidebar_promo', 'tiers', 'channels:<community>',
 * 'group:<community>', 'upgrade:<community or default>'). Members only ever see what's published; publishing applies
 * the rows to the live tables and deletes them, discarding deletes them.
 */
export const portalDrafts = pgTable(
  "portal_drafts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    portalId: uuid("portal_id").notNull(),
    key: text("key").notNull(),
    value: jsonb("value").notNull(),
    updatedBy: uuid("updated_by").references(() => profiles.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [
    subFk("portal_drafts_sub_account_fk", t),
    foreignKey({ name: "portal_drafts_portal_fk", columns: [t.portalId, t.subAccountId], foreignColumns: [portals.id, portals.subAccountId] }).onDelete("cascade"),
    unique("portal_drafts_key").on(t.portalId, t.key),
    check("portal_drafts_key_check", sql`${t.key} ~ '^(theme|menu_tabs|sidebar_links|sidebar_promo|tiers|channels:[0-9a-f-]{36}|group:[0-9a-f-]{36}|upgrade:([0-9a-f-]{36}|default))$'`),
    check("portal_drafts_value_check", sql`length(${t.value}::text) <= 200000`),
  ],
);
