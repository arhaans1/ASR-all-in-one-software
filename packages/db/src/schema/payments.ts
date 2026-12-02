import { sql } from "drizzle-orm";
import { check, foreignKey, index, integer, jsonb, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { profiles, subAccounts } from "./tenancy";

const tenantColumns = {
  agencyId: uuid("agency_id").notNull(),
  subAccountId: uuid("sub_account_id").notNull(),
};

const timestamps = {
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
};

/**
 * A client's own Razorpay or Stripe account (money goes straight to them). Secrets are encrypted
 * by the app (APP_ENCRYPTION_KEY) and aren't readable through the API roles.
 */
export const paymentAccounts = pgTable(
  "payment_accounts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    provider: text("provider").notNull(),
    /** Razorpay key id (public); null for Stripe. */
    publicKey: text("public_key"),
    encryptedSecret: text("encrypted_secret").notNull(),
    encryptedWebhookSecret: text("encrypted_webhook_secret"),
    keyHint: text("key_hint").notNull(),
    testMode: integer("test_mode").notNull().default(1),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [
    foreignKey({ name: "payment_accounts_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    unique("payment_accounts_provider_key").on(t.subAccountId, t.provider),
    check("payment_accounts_provider_check", sql`${t.provider} in ('razorpay', 'stripe')`),
  ],
);

/** Something a client sells (one-time price). */
export const products = pgTable(
  "products",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    name: text("name").notNull(),
    description: text("description"),
    /** In the smallest unit (paise, cents). */
    amount: integer("amount").notNull(),
    currency: text("currency").notNull().default("INR"),
    provider: text("provider").notNull().default("razorpay"),
    tags: text("tags").array().notNull().default(sql`'{}'::text[]`),
    successMessage: text("success_message"),
    redirectUrl: text("redirect_url"),
    /** Buying this product gives access to this course. */
    courseId: uuid("course_id"),
    /** Buying this product gives access to this community. */
    communityId: uuid("community_id"),
    /** Agency only (internal accounts): buying this creates a client account on this client plan. */
    saasPlanId: uuid("saas_plan_id"),
    status: text("status").notNull().default("active"),
    ...timestamps,
  },
  (t) => [
    foreignKey({ name: "products_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    unique("products_id_sub_account_key").on(t.id, t.subAccountId),
    check("products_amount_check", sql`${t.amount} between 100 and 100000000`),
    check("products_currency_check", sql`${t.currency} in ('INR', 'USD', 'EUR', 'GBP', 'AED', 'SGD', 'AUD')`),
    check("products_provider_check", sql`${t.provider} in ('razorpay', 'stripe')`),
    check("products_status_check", sql`${t.status} in ('active', 'archived')`),
    index("products_sub_account_idx").on(t.subAccountId),
  ],
);

/** One checkout. Becomes "paid" only after the provider confirms it (webhook or status check). */
export const orders = pgTable(
  "orders",
  {
    id: uuid("id").primaryKey(),
    ...tenantColumns,
    productId: uuid("product_id"),
    productName: text("product_name").notNull(),
    contactId: uuid("contact_id"),
    amount: integer("amount").notNull(),
    currency: text("currency").notNull(),
    provider: text("provider").notNull(),
    /** Razorpay payment link id or Stripe checkout session id. */
    providerRef: text("provider_ref").notNull(),
    providerPaymentId: text("provider_payment_id"),
    status: text("status").notNull().default("pending"),
    customer: jsonb("customer").$type<{ name?: string; email?: string; phone?: string }>().notNull().default({}),
    paidAt: timestamp("paid_at", { withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    foreignKey({ name: "orders_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    unique("orders_provider_ref_key").on(t.provider, t.providerRef),
    check("orders_status_check", sql`${t.status} in ('pending', 'paid', 'failed', 'refunded')`),
    index("orders_sub_account_idx").on(t.subAccountId, t.createdAt.desc()),
    index("orders_contact_idx").on(t.contactId),
  ],
);
