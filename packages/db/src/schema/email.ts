import { sql } from "drizzle-orm";
import { boolean, check, date, foreignKey, index, integer, pgTable, primaryKey, text, timestamp, unique, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { agencies, profiles, subAccounts } from "./tenancy";

const tenantColumns = {
  agencyId: uuid("agency_id").notNull(),
  subAccountId: uuid("sub_account_id").notNull(),
};

const timestamps = {
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
};

/**
 * A client's own domain for the built-in email service (Amazon SES identity with Easy DKIM).
 * Once verified, mail can go out as anything@domain. Status is refreshed from SES.
 */
export const sendingDomains = pgTable(
  "sending_domains",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    domain: text("domain").notNull(),
    /** pending → verified, or failed (DNS records not found in time / removed). */
    status: text("status").notNull().default("pending"),
    /** Easy DKIM tokens: three CNAMEs <token>._domainkey.<domain> → <token>.dkim.amazonses.com */
    dkimTokens: text("dkim_tokens").array().notNull().default(sql`'{}'::text[]`),
    /** Custom MAIL FROM subdomain (SPF alignment for DMARC), e.g. bounce.example.com. */
    mailFromDomain: text("mail_from_domain"),
    mailFromStatus: text("mail_from_status"),
    lastError: text("last_error"),
    lastCheckedAt: timestamp("last_checked_at", { withTimezone: true }),
    verifiedAt: timestamp("verified_at", { withTimezone: true }),
    /**
     * Replies at reply.<domain> (SES receiving): null = off; pending → verified, or failed. The reply
     * subdomain is its own SES identity in the receiving region (Easy DKIM tokens below) with an MX record.
     */
    replyStatus: text("reply_status"),
    replyDkimTokens: text("reply_dkim_tokens").array().notNull().default(sql`'{}'::text[]`),
    replyError: text("reply_error"),
    replyCheckedAt: timestamp("reply_checked_at", { withTimezone: true }),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [
    foreignKey({ name: "sending_domains_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    // An SES identity belongs to one place only.
    unique("sending_domains_domain_key").on(t.domain),
    unique("sending_domains_id_sub_account_key").on(t.id, t.subAccountId),
    check("sending_domains_status_check", sql`${t.status} in ('pending', 'verified', 'failed')`),
    check("sending_domains_reply_status_check", sql`${t.replyStatus} in ('pending', 'verified', 'failed')`),
    check("sending_domains_domain_check", sql`${t.domain} ~ '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\\.)+[a-z]{2,63}$'`),
  ],
);

/**
 * An agency's own domain for the built-in email service (Amazon SES identity with Easy DKIM). The
 * default one is shared by the agency's client accounts: those without their own verified domain
 * send from <account-alias>@<this domain> instead of the platform's shared domain.
 */
export const agencySendingDomains = pgTable(
  "agency_sending_domains",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    agencyId: uuid("agency_id")
      .notNull()
      .references(() => agencies.id, { onDelete: "cascade" }),
    domain: text("domain").notNull(),
    /** pending → verified, or failed (DNS records not found in time / removed). */
    status: text("status").notNull().default("pending"),
    dkimTokens: text("dkim_tokens").array().notNull().default(sql`'{}'::text[]`),
    mailFromDomain: text("mail_from_domain"),
    mailFromStatus: text("mail_from_status"),
    lastError: text("last_error"),
    lastCheckedAt: timestamp("last_checked_at", { withTimezone: true }),
    verifiedAt: timestamp("verified_at", { withTimezone: true }),
    /**
     * Replies at reply.<domain> (SES receiving): null = off; pending → verified, or failed. The reply
     * subdomain is its own SES identity in the receiving region (Easy DKIM tokens below) with an MX record.
     */
    replyStatus: text("reply_status"),
    replyDkimTokens: text("reply_dkim_tokens").array().notNull().default(sql`'{}'::text[]`),
    replyError: text("reply_error"),
    replyCheckedAt: timestamp("reply_checked_at", { withTimezone: true }),
    /** The domain client accounts share (one per agency; used only while verified). */
    isDefault: boolean("is_default").notNull().default(false),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [
    unique("agency_sending_domains_domain_key").on(t.domain),
    index("agency_sending_domains_agency_idx").on(t.agencyId),
    uniqueIndex("agency_sending_domains_default_key").on(t.agencyId).where(sql`${t.isDefault}`),
    check("agency_sending_domains_status_check", sql`${t.status} in ('pending', 'verified', 'failed')`),
    check("agency_sending_domains_reply_status_check", sql`${t.replyStatus} in ('pending', 'verified', 'failed')`),
    check("agency_sending_domains_domain_check", sql`${t.domain} ~ '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\\.)+[a-z]{2,63}$'`),
  ],
);

/**
 * How a sub-account sends email. Built-in (Amazon SES, billed through us) is the default; a client
 * can switch to their own SMTP (the "email" channel). Without a verified domain, built-in mail goes
 * out from a shared alias <fallback_local>@mail.asrmediapro.com with replies to `reply_to`.
 */
export const emailSettings = pgTable(
  "email_settings",
  {
    ...tenantColumns,
    provider: text("provider").notNull().default("builtin_ses"),
    domainId: uuid("domain_id"),
    /** The part before @ on the verified domain, e.g. "hello". */
    fromLocal: text("from_local"),
    fromName: text("from_name"),
    replyTo: text("reply_to"),
    /** Postal address shown in marketing emails (required by anti-spam laws). */
    physicalAddress: text("physical_address"),
    /** Shared-domain alias, fixed once chosen. */
    fallbackLocal: text("fallback_local").notNull(),
    /** Built-in sending paused (bounce/complaint rates too high); an agency admin can resume. */
    pausedAt: timestamp("paused_at", { withTimezone: true }),
    pauseReason: text("pause_reason"),
    /** Last time an admin resumed sending; the rate check only counts mail sent after it. */
    resumedAt: timestamp("resumed_at", { withTimezone: true }),
    /** Amazon SES tenant this account sends through (AWS_SES_TENANTS=on), and the resources associated with it. */
    sesTenant: text("ses_tenant"),
    sesTenantResources: text("ses_tenant_resources").array().notNull().default(sql`'{}'::text[]`),
    /** Monthly built-in email cap for this account, set by its agency (null = only the agency's plan allowance). */
    monthlyCap: integer("monthly_cap"),
    /**
     * Replies to built-in email come back into Conversations through Amazon SES receiving (a reply
     * address on SES_INBOUND_DOMAIN). Off: replies go to `reply_to` (e.g. a mailbox read over IMAP).
     */
    inboundReplies: boolean("inbound_replies").notNull().default(true),
    /** Also forward a copy of each reply to this real inbox. */
    inboundForwardTo: text("inbound_forward_to"),
    /** Replies to the account address from unknown senders become contacts (like the IMAP setting). */
    inboundCreateContacts: boolean("inbound_create_contacts").notNull().default(false),
    ...timestamps,
  },
  (t) => [
    primaryKey({ name: "email_settings_pkey", columns: [t.subAccountId] }),
    foreignKey({ name: "email_settings_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    unique("email_settings_fallback_local_key").on(t.fallbackLocal),
    check("email_settings_provider_check", sql`${t.provider} in ('builtin_ses', 'custom_smtp')`),
    check("email_settings_from_local_check", sql`${t.fromLocal} ~ '^[a-z0-9][a-z0-9._+-]{0,63}$'`),
    check("email_settings_fallback_local_check", sql`${t.fallbackLocal} ~ '^[a-z0-9][a-z0-9-]{0,62}$'`),
    check("email_settings_monthly_cap_check", sql`${t.monthlyCap} is null or ${t.monthlyCap} > 0`),
  ],
);

/** Daily built-in email counts per sub-account (from SES events). The basis for future billing. */
export const emailUsage = pgTable(
  "email_usage",
  {
    ...tenantColumns,
    day: date("day").notNull(),
    sent: integer("sent").notNull().default(0),
    delivered: integer("delivered").notNull().default(0),
    bounced: integer("bounced").notNull().default(0),
    complained: integer("complained").notNull().default(0),
    opened: integer("opened").notNull().default(0),
    clicked: integer("clicked").notNull().default(0),
  },
  (t) => [
    primaryKey({ name: "email_usage_pkey", columns: [t.subAccountId, t.day] }),
    foreignKey({ name: "email_usage_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    index("email_usage_agency_day_idx").on(t.agencyId, t.day),
  ],
);
