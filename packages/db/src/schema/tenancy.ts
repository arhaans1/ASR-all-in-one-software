import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { authUsers } from "drizzle-orm/supabase";

/**
 * Tenancy shape: Platform → Agencies → Sub-accounts (one per client business) → Users.
 *
 * Every tenant-owned table carries agency_id AND sub_account_id, tied together with a
 * composite foreign key to sub_accounts(id, agency_id) so the two can never disagree.
 * Row-level security (see migrations/0001_rls.sql) is what actually keeps tenants apart.
 */

export const agencyRole = pgEnum("agency_role", ["owner", "staff"]);
export const subAccountRole = pgEnum("sub_account_role", ["admin", "user"]);

const timestamps = {
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
};

export const agencies = pgTable("agencies", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  slug: text("slug").notNull().unique(),
  /** White-label settings: logo URL, colours, custom app domain, sender domain. */
  branding: jsonb("branding").$type<AgencyBranding>().notNull().default({}),
  plan: text("plan").notNull().default("free"),
  /** SaaS mode: days a client account keeps working after its plan's payment fails, before it's paused (0: straight away). */
  clientGraceDays: integer("client_grace_days").notNull().default(0),
  /**
   * ASR's billing of this agency: set when a renewal fails (app.agency_billing_pause). While set, the
   * agency's client accounts are closed to their teams (app.can_uncached); agency pages stay open so the
   * owner can pay. Cleared by the next successful charge or by cancellation. The pay link itself is on
   * agency_subscriptions.pay_url (owners only), since the client accounts' people can read this row.
   */
  billingPausedAt: timestamp("billing_paused_at", { withTimezone: true }),
  /** When the owners were emailed the pay link for the current pause (once per failure). */
  billingPauseEmailedAt: timestamp("billing_pause_emailed_at", { withTimezone: true }),
  /** Archived by a platform admin (app.archive_agency): hidden and nobody can sign in; restorable for 30 days, then purged. */
  deletedAt: timestamp("deleted_at", { withTimezone: true }),
  deletedBy: uuid("deleted_by"),
  /**
   * The platform's own agency (ASR Media Pro): its sign-in emails always use the platform's look and address, even with
   * an app domain. Set only by platform admins (app.set_platform_agency); at most one.
   */
  isPlatform: boolean("is_platform").notNull().default(false),
  ...timestamps,
}, (t) => [
  check("agencies_client_grace_days_check", sql`${t.clientGraceDays} between 0 and 60`),
  uniqueIndex("agencies_one_platform").on(t.isPlatform).where(sql`${t.isPlatform}`),
]);

export type AgencyBranding = {
  logoUrl?: string;
  /** Optional logo for dark backgrounds (light text): emails in dark mode. */
  logoUrlDark?: string;
  primaryColor?: string;
  appDomain?: string;
  emailSenderDomain?: string;
  /** Client onboarding: the agency's Meta Business ID (clients add it as a partner) and welcome video. */
  metaBusinessId?: string;
  welcomeVideoUrl?: string;
};

/** One row per Supabase auth user. Created by a trigger on auth.users. */
export const profiles = pgTable("profiles", {
  id: uuid("id")
    .primaryKey()
    .references(() => authUsers.id, { onDelete: "cascade" }),
  email: text("email"),
  fullName: text("full_name"),
  /** "staff" logs in to the app; "customer" is an end customer with a portal account only (no memberships). */
  kind: text("kind").notNull().default("staff"),
  /** Added under the person's emails from the inbox when they tick "Add my signature" (docs/CONVERSATIONS.md "Email signature"). */
  emailSignature: text("email_signature"),
  ...timestamps,
}, (t) => [check("profiles_email_signature_check", sql`${t.emailSignature} IS NULL OR char_length(${t.emailSignature}) <= 1000`)]);

export const agencyMembers = pgTable(
  "agency_members",
  {
    agencyId: uuid("agency_id")
      .notNull()
      .references(() => agencies.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => profiles.id, { onDelete: "cascade" }),
    role: agencyRole("role").notNull().default("staff"),
    createdAt: timestamps.createdAt,
  },
  (t) => [primaryKey({ columns: [t.agencyId, t.userId] }), index("agency_members_user_idx").on(t.userId)],
);

export const subAccounts = pgTable(
  "sub_accounts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    agencyId: uuid("agency_id")
      .notNull()
      .references(() => agencies.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    timezone: text("timezone").notNull().default("Asia/Kolkata"),
    /**
     * The business's phone and address (Settings → Account), for {{location.phone}} / {{location.address}} in messages,
     * documents and pages (docs/CUSTOM-VALUES.md). Set with app.set_sub_account_business.
     */
    businessPhone: text("business_phone"),
    businessAddress: text("business_address"),
    /** "client": a client business. "internal": the agency's own workspace (later its SaaS billing source). */
    kind: text("kind").notNull().default("client"),
    status: text("status").notNull().default("active"),
    /** The agency's client plan (plans.level = 'sub_account'), if any. */
    planId: uuid("plan_id"),
    /** SaaS mode: the subscription (in the agency's own account) that pays for this account. FK in SQL (0141). */
    billingSubscriptionId: uuid("billing_subscription_id"),
    /** SaaS mode: when the account is (or will be) paused for its client's people; agency staff keep access. */
    billingPausedAt: timestamp("billing_paused_at", { withTimezone: true }),
    billingPauseReason: text("billing_pause_reason"),
    /** The funnel the agency builds for this client (docs/ONBOARDING-REVAMP.md); the project is launched from it. */
    funnelType: text("funnel_type"),
    /**
     * Who runs the account (docs/ONBOARDING-REVAMP.md §6): "managed" by the agency (funnel type, onboarding, project
     * tracker and the agency's fixed Library folders) or "self" (managed by the client: none of those, just the Library
     * with their own folders). Set with app.set_sub_account_management.
     */
    management: text("management").notNull().default("managed"),
    /**
     * Onboarding lock (docs/ONBOARDING-REVAMP.md "Onboarding lock"): "locked" keeps the client's own logins on the
     * Onboarding tab until onboarding is complete (app.can refuses everything but Client onboarding for them); "open"
     * (the default) doesn't. Managed client accounts only. Set with app.set_onboarding_lock; opened by
     * app.complete_onboarding once the client is done.
     */
    onboardingLock: text("onboarding_lock").notNull().default("open"),
    /** When the client first finished onboarding (intake submitted and every required step done; app.complete_onboarding). */
    onboardingCompletedAt: timestamp("onboarding_completed_at", { withTimezone: true }),
    /**
     * Whether AI features in this account may use the agency's AI keys (docs/AI-CONNECTION.md) when it has none of its
     * own. The agency turns it off per client on Agency → AI settings (app.set_sub_account_agency_ai).
     */
    agencyAi: boolean("agency_ai").notNull().default(true),
    /**
     * The most Library and contact files this account can keep, in bytes (docs/R2.md "Storage used and limits"). Null: the
     * client plan's limit, or none. Set with app.set_sub_account_storage_limit.
     */
    storageLimitBytes: bigint("storage_limit_bytes", { mode: "number" }),
    /** Archived (app.archive_sub_account): hidden and nobody can sign in; restorable for 30 days, then purged. */
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    deletedBy: uuid("deleted_by"),
    ...timestamps,
  },
  (t) => [
    check("sub_accounts_billing_pause_reason_check", sql`${t.billingPauseReason} is null or ${t.billingPauseReason} in ('payment_failed', 'cancelled', 'manual')`),
    index("sub_accounts_billing_subscription_idx").on(t.billingSubscriptionId),
    check("sub_accounts_storage_limit_check", sql`${t.storageLimitBytes} is null or ${t.storageLimitBytes} > 0`),
    check("sub_accounts_kind_check", sql`${t.kind} in ('client', 'internal')`),
    check("sub_accounts_status_check", sql`${t.status} in ('active', 'suspended')`),
    check("sub_accounts_management_check", sql`${t.management} in ('managed', 'self')`),
    check("sub_accounts_onboarding_lock_check", sql`${t.onboardingLock} in ('open', 'locked')`),
    check("sub_accounts_funnel_type_check", sql`${t.funnelType} ~ '^[a-z][a-z0-9_]{1,63}$'`),
    // Target for the composite foreign keys on every tenant table.
    unique("sub_accounts_id_agency_key").on(t.id, t.agencyId),
    index("sub_accounts_agency_idx").on(t.agencyId),
  ],
);

export const subAccountMembers = pgTable(
  "sub_account_members",
  {
    subAccountId: uuid("sub_account_id").notNull(),
    agencyId: uuid("agency_id").notNull(),
    userId: uuid("user_id")
      .notNull()
      .references(() => profiles.id, { onDelete: "cascade" }),
    role: subAccountRole("role").notNull().default("user"),
    /** Modules a sub-account "user" may open (admins and agency staff see everything). */
    modules: text("modules").array().notNull().default(sql`'{}'::text[]`),
    createdAt: timestamps.createdAt,
  },
  (t) => [
    primaryKey({ columns: [t.subAccountId, t.userId] }),
    foreignKey({
      name: "sub_account_members_sub_account_fk",
      columns: [t.subAccountId, t.agencyId],
      foreignColumns: [subAccounts.id, subAccounts.agencyId],
    }).onDelete("cascade"),
    index("sub_account_members_user_idx").on(t.userId),
  ],
);

/** Platform staff ("owner", "admin", "support"). Managed in the database only. */
export const platformAdmins = pgTable("platform_admins", {
  userId: uuid("user_id")
    .primaryKey()
    .references(() => profiles.id, { onDelete: "cascade" }),
  role: text("role").notNull().default("owner"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * An invitation to become a super admin (platform_admins role owner) for someone who has no account yet. Platform
 * records, not tenant data: read and written only through the app.platform_* functions (owners only), and accepted
 * through app.accept_platform_invite(), which checks the signed-in person's email. Only a hash of the token is kept.
 */
export const platformAdminInvites = pgTable(
  "platform_admin_invites",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    email: text("email").notNull(),
    /** The invited person's phone (E.164): their sign-in WhatsApp number once they accept (login_phones). Null on older invitations. */
    phone: text("phone"),
    tokenHash: text("token_hash").notNull().unique(),
    invitedBy: uuid("invited_by").references(() => profiles.id, { onDelete: "set null" }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    acceptedAt: timestamp("accepted_at", { withTimezone: true }),
    acceptedBy: uuid("accepted_by").references(() => profiles.id, { onDelete: "set null" }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("platform_admin_invites_email_check", sql`${t.email} = lower(btrim(${t.email})) and char_length(${t.email}) between 3 and 320`),
    check("platform_admin_invites_phone_check", sql`${t.phone} ~ '^\\+[1-9][0-9]{7,14}$'`),
    uniqueIndex("platform_admin_invites_open_email_key").on(t.email).where(sql`${t.acceptedAt} is null and ${t.revokedAt} is null`),
  ],
);

/**
 * An invitation to join an agency team (sub_account_id null, agency_role set) or a client
 * sub-account (sub_account_id + sub_account_role set). Only a hash of the link token is stored;
 * invitations are accepted through app.accept_invitation(), which checks the invitee's email.
 */
export const invitations = pgTable(
  "invitations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    agencyId: uuid("agency_id")
      .notNull()
      .references(() => agencies.id, { onDelete: "cascade" }),
    subAccountId: uuid("sub_account_id"),
    email: text("email").notNull(),
    /** The invited person's phone (E.164): their sign-in WhatsApp number once they accept (login_phones). Null on older invitations. */
    phone: text("phone"),
    agencyRole: agencyRole("agency_role"),
    subAccountRole: subAccountRole("sub_account_role"),
    modules: text("modules").array().notNull().default(sql`'{}'::text[]`),
    /** A system role given on accept instead of the legacy one (e.g. "sub_owner" for a new client's owner). */
    membershipRole: text("membership_role"),
    /** A role picked in the invite (custom or system; roles.id, foreign key in migration 0276), applied on accept with data_scope. */
    roleId: uuid("role_id"),
    dataScope: text("data_scope"),
    tokenHash: text("token_hash").notNull().unique(),
    invitedBy: uuid("invited_by").references(() => profiles.id, { onDelete: "set null" }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    acceptedAt: timestamp("accepted_at", { withTimezone: true }),
    acceptedBy: uuid("accepted_by").references(() => profiles.id, { onDelete: "set null" }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    foreignKey({
      name: "invitations_sub_account_fk",
      columns: [t.subAccountId, t.agencyId],
      foreignColumns: [subAccounts.id, subAccounts.agencyId],
    }).onDelete("cascade"),
    check(
      "invitations_kind_check",
      sql`(${t.subAccountId} is null and ${t.agencyRole} is not null and ${t.subAccountRole} is null)
        or (${t.subAccountId} is not null and ${t.subAccountRole} is not null and ${t.agencyRole} is null)`,
    ),
    check("invitations_data_scope_check", sql`${t.dataScope} is null or ${t.dataScope} in ('all', 'team', 'assigned')`),
    check("invitations_phone_check", sql`${t.phone} ~ '^\\+[1-9][0-9]{7,14}$'`),
    index("invitations_agency_idx").on(t.agencyId),
    index("invitations_sub_account_idx").on(t.subAccountId),
  ],
);

/**
 * Who did what, when, in which sub-account. Written only by database triggers, so it is
 * complete even if app code forgets. No foreign keys: the log must outlive what it describes.
 */
export const auditLog = pgTable(
  "audit_log",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    agencyId: uuid("agency_id"),
    subAccountId: uuid("sub_account_id"),
    actorUserId: uuid("actor_user_id"),
    /** Set when the change was made while someone was logged in as the actor ("log in as"). */
    impersonatorUserId: uuid("impersonator_user_id"),
    action: text("action").notNull(),
    entityType: text("entity_type").notNull(),
    entityId: uuid("entity_id"),
    metadata: jsonb("metadata").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamps.createdAt,
  },
  (t) => [
    index("audit_log_agency_idx").on(t.agencyId, t.createdAt.desc()),
    index("audit_log_sub_account_idx").on(t.subAccountId, t.createdAt.desc()),
    // The activity page's people filter walks these one person at a time (listAuditPeople).
    index("audit_log_agency_actor_idx").on(t.agencyId, t.actorUserId).where(sql`actor_user_id is not null`),
    index("audit_log_agency_impersonator_idx").on(t.agencyId, t.impersonatorUserId).where(sql`impersonator_user_id is not null`),
  ],
);

/**
 * Metered usage (emails, SMS, WhatsApp, AI) for plan limits and reporting. Written only through
 * app.record_usage(); counts like contacts or seats are computed live instead.
 */
export const usageEvents = pgTable(
  "usage_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    agencyId: uuid("agency_id")
      .notNull()
      .references(() => agencies.id, { onDelete: "cascade" }),
    subAccountId: uuid("sub_account_id"),
    meter: text("meter").notNull(),
    quantity: integer("quantity").notNull().default(1),
    metadata: jsonb("metadata").$type<Record<string, unknown>>().notNull().default({}),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: "usage_events_sub_account_fk",
      columns: [t.subAccountId, t.agencyId],
      foreignColumns: [subAccounts.id, subAccounts.agencyId],
    }).onDelete("cascade"),
    check("usage_events_meter_check", sql`${t.meter} in ('email', 'sms', 'whatsapp', 'ai_requests', 'ai_tokens')`),
    check("usage_events_quantity_check", sql`${t.quantity} > 0`),
    index("usage_events_agency_meter_idx").on(t.agencyId, t.meter, t.occurredAt),
  ],
);

/**
 * An agency's paid plan with ASR (platform billing through ASR's own Razorpay / Stripe account).
 * Written only by app.apply_billing_event(), called by the server after a signed webhook.
 */
export const agencySubscriptions = pgTable(
  "agency_subscriptions",
  {
    agencyId: uuid("agency_id")
      .primaryKey()
      .references(() => agencies.id, { onDelete: "cascade" }),
    provider: text("provider").notNull(),
    plan: text("plan").notNull(),
    providerSubscriptionId: text("provider_subscription_id").notNull(),
    status: text("status").notNull(),
    currentPeriodEnd: timestamp("current_period_end", { withTimezone: true }),
    /** When this agency first had a live paid plan (set by a trigger): no free trial after that. */
    firstActiveAt: timestamp("first_active_at", { withTimezone: true }),
    /** The free trial on the current subscription ends (first charge), if it had one. */
    trialEndsAt: timestamp("trial_ends_at", { withTimezone: true }),
    /** A downgrade the owner asked for: switches at the next renewal. */
    pendingPlan: text("pending_plan"),
    /** After a failed renewal: the provider's page to pay it (Stripe hosted invoice or Razorpay subscription link). */
    payUrl: text("pay_url"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("agency_subscriptions_provider_ref_key").on(t.provider, t.providerSubscriptionId),
    check("agency_subscriptions_pay_url_check", sql`${t.payUrl} IS NULL OR (${t.payUrl} LIKE 'https://%' AND length(${t.payUrl}) <= 2000)`),
    check("agency_subscriptions_provider_check", sql`${t.provider} in ('razorpay', 'stripe')`),
    check("agency_subscriptions_plan_check", sql`${t.plan} in ('starter', 'pro')`),
    check("agency_subscriptions_pending_plan_check", sql`${t.pendingPlan} is null or ${t.pendingPlan} in ('starter', 'pro')`),
    check("agency_subscriptions_status_check", sql`${t.status} in ('pending', 'active', 'past_due', 'cancelled')`),
  ],
);

/**
 * Each person's own settings, remembered across devices: which fields show on deal cards, the
 * light/dark theme, and similar. Not tenant data: only the person can read or change their row.
 */
export const userPreferences = pgTable("user_preferences", {
  userId: uuid("user_id")
    .primaryKey()
    .references(() => profiles.id, { onDelete: "cascade" }),
  prefs: jsonb("prefs").$type<Record<string, unknown>>().notNull().default({}),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Custom menu links an agency adds to its client accounts' sidebars (docs/HIERARCHY.md "Custom menu links"): a report,
 * a help desk, a booking page. Shown in every account, or only the ones chosen; opened in a new tab or inside the app.
 */
export const agencyMenuLinks = pgTable(
  "agency_menu_links",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    agencyId: uuid("agency_id")
      .notNull()
      .references(() => agencies.id, { onDelete: "cascade" }),
    label: text("label").notNull(),
    /** https only. May contain {{account.id}} and {{account.name}}, filled in for the account it's opened from. */
    url: text("url").notNull(),
    /** "new_tab", or "embed" (shown inside the app in a frame; some sites don't allow that). */
    openIn: text("open_in").notNull().default("new_tab"),
    /** The client accounts it shows in; null = all of them. */
    subAccountIds: uuid("sub_account_ids").array(),
    position: integer("position").notNull().default(0),
    ...timestamps,
  },
  (t) => [
    index("agency_menu_links_agency_idx").on(t.agencyId, t.position),
    check("agency_menu_links_label_check", sql`char_length(${t.label}) between 1 and 40`),
    check("agency_menu_links_url_check", sql`${t.url} ~ '^https://[^\\s]+$' and char_length(${t.url}) <= 2000`),
    check("agency_menu_links_open_in_check", sql`${t.openIn} in ('new_tab', 'embed')`),
  ],
);

/**
 * A client account's brand kit (GHL's "Brand boards", docs/BRAND-KIT.md): its colours (the first is the main one),
 * page font, tagline and tone of voice. New pages, forms and emails start from it, the page editor offers its colours
 * and the AI writers and the MCP brand kit use it. The logo stays in Settings (tax_profiles.logo_url). One row per
 * account, made on first save; without one, the agency's colour is used as before.
 */
export const brandKits = pgTable(
  "brand_kits",
  {
    subAccountId: uuid("sub_account_id").primaryKey(),
    agencyId: uuid("agency_id").notNull(),
    /** #rrggbb, lower case, up to 8, the main colour first. */
    colors: text("colors").array().notNull().default(sql`'{}'::text[]`),
    /** The page font: "sans" or "serif" (as page themes). */
    font: text("font").notNull().default("sans"),
    tagline: text("tagline"),
    /** How the business talks, for the AI writers ("warm, simple English, no jargon"). */
    voice: text("voice"),
    /** The business's own privacy policy and terms (https), linked from the student portal instead of the platform's. */
    privacyUrl: text("privacy_url"),
    termsUrl: text("terms_url"),
    /** The business's public name (student portal sign-in, tab title); empty = the client account's name. */
    businessName: text("business_name"),
    ...timestamps,
  },
  (t) => [
    foreignKey({ name: "brand_kits_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    check("brand_kits_colors_check", sql`cardinality(${t.colors}) <= 8 and array_to_string(${t.colors}, ',') ~ '^(#[0-9a-f]{6}(,#[0-9a-f]{6})*)?$'`),
    check("brand_kits_font_check", sql`${t.font} in ('sans', 'serif')`),
    check("brand_kits_lengths_check", sql`(${t.tagline} is null or char_length(${t.tagline}) <= 200) and (${t.voice} is null or char_length(${t.voice}) <= 1000)`),
    check("brand_kits_business_name_check", sql`${t.businessName} is null or char_length(${t.businessName}) between 1 and 120`),
    check(
      "brand_kits_legal_urls_check",
      sql`(${t.privacyUrl} is null or (${t.privacyUrl} ~ '^https://' and char_length(${t.privacyUrl}) <= 500)) and (${t.termsUrl} is null or (${t.termsUrl} ~ '^https://' and char_length(${t.termsUrl}) <= 500))`,
    ),
  ],
);
