import { sql } from "drizzle-orm";
import { boolean, check, foreignKey, index, pgTable, smallint, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { contacts } from "./crm";
import { profiles, subAccounts } from "./tenancy";

const tenantColumns = {
  agencyId: uuid("agency_id").notNull(),
  subAccountId: uuid("sub_account_id").notNull(),
};

/** A client account's review settings: where happy customers post a review, and the request message. */
export const reputationSettings = pgTable(
  "reputation_settings",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    /** The "write a review" link (Google Business Profile, or any review site). */
    reviewUrl: text("review_url"),
    /** The request; {{first_name}}, {{business}} and {{link}} are filled in. */
    message: text("message"),
    emailSubject: text("email_subject"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "reputation_settings_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    unique("reputation_settings_sub_account_key").on(t.subAccountId),
    check("reputation_settings_url_check", sql`${t.reviewUrl} is null or (${t.reviewUrl} ~ '^https://[^[:space:]"<>]+$' and length(${t.reviewUrl}) <= 1000)`),
    check("reputation_settings_message_check", sql`${t.message} is null or char_length(${t.message}) <= 1000`),
    check("reputation_settings_subject_check", sql`${t.emailSubject} is null or char_length(${t.emailSubject}) <= 200`),
  ],
);

/**
 * One review request sent to a contact. The contact opens a private link (/rate/<token>), rates 1-5,
 * may leave private feedback, and is offered the review site whatever they rate (no "review gating").
 */
export const reputationRequests = pgTable(
  "reputation_requests",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    contactId: uuid("contact_id").notNull(),
    channel: text("channel").notNull(),
    /** The secret in the link (random, URL-safe). */
    token: text("token").notNull(),
    sentBy: uuid("sent_by").references(() => profiles.id, { onDelete: "set null" }),
    openedAt: timestamp("opened_at", { withTimezone: true }),
    rating: smallint("rating"),
    feedback: text("feedback"),
    ratedAt: timestamp("rated_at", { withTimezone: true }),
    reviewClickedAt: timestamp("review_clicked_at", { withTimezone: true }),
    /** A few words the contact wrote for others to read (docs/REPUTATION.md "Reviews widget"), set once from their link. */
    testimonial: text("testimonial"),
    /** The contact allowed their first name, rating and words to be shown on the business's website. */
    publicOk: boolean("public_ok").notNull().default(false),
    /** The team chose to show it in the reviews widget (only with the contact's permission). */
    shownAt: timestamp("shown_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "reputation_requests_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    foreignKey({ name: "reputation_requests_contact_fk", columns: [t.contactId, t.subAccountId], foreignColumns: [contacts.id, contacts.subAccountId] }).onDelete("cascade"),
    unique("reputation_requests_token_key").on(t.token),
    check("reputation_requests_channel_check", sql`${t.channel} in ('email', 'whatsapp', 'whatsapp_qr')`),
    check("reputation_requests_token_check", sql`char_length(${t.token}) between 20 and 64`),
    check("reputation_requests_rating_check", sql`${t.rating} is null or ${t.rating} between 1 and 5`),
    check("reputation_requests_feedback_check", sql`${t.feedback} is null or char_length(${t.feedback}) <= 2000`),
    check("reputation_requests_testimonial_check", sql`${t.testimonial} is null or char_length(${t.testimonial}) <= 1000`),
    check("reputation_requests_shown_check", sql`${t.shownAt} is null or (${t.publicOk} and ${t.rating} is not null)`),
    index("reputation_requests_sub_account_idx").on(t.subAccountId, t.createdAt),
    index("reputation_requests_shown_idx").on(t.subAccountId, t.shownAt).where(sql`${t.shownAt} is not null`),
    index("reputation_requests_contact_idx").on(t.contactId, t.createdAt),
  ],
);
