import { sql } from "drizzle-orm";
import { boolean, check, index, integer, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { messagingChannels } from "./conversations";
import { agencies, profiles } from "./tenancy";

/**
 * The WhatsApp number an agency sends sign-in codes from (docs/ARCHITECTURE.md "An agency's own WhatsApp number for
 * codes"): one per agency. source "own": a number connected here (its sealed token in encrypted_secret, never
 * selectable); "channel": the WhatsApp (API) number of one of the agency's client accounts, whose token stays on that
 * channel. Without a row, or while it isn't ready, codes go from the platform's number (OTP_WHATSAPP_CHANNEL_ID).
 * Written only by app.save_agency_otp_sender and the server-only app.agency_otp_* functions.
 */
export const agencyOtpSenders = pgTable(
  "agency_otp_senders",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    agencyId: uuid("agency_id")
      .notNull()
      .unique()
      .references(() => agencies.id, { onDelete: "cascade" }),
    source: text("source").notNull(),
    channelId: uuid("channel_id").references(() => messagingChannels.id, { onDelete: "cascade" }),
    encryptedSecret: text("encrypted_secret"),
    phoneNumberId: text("phone_number_id"),
    wabaId: text("waba_id").notNull(),
    address: text("address"),
    verifiedName: text("verified_name"),
    /** How an own number was connected: "manual" (their Meta app's token) or "embedded" (Embedded Signup). */
    mode: text("mode").notNull().default("manual"),
    subscribed: boolean("subscribed").notNull().default(false),
    registration: text("registration").notNull().default("done"),
    registrationTries: integer("registration_tries").notNull().default(0),
    registrationError: text("registration_error"),
    templateName: text("template_name"),
    templateLang: text("template_lang"),
    templateId: text("template_id"),
    /** Meta's review of the code template; null: not submitted. */
    templateStatus: text("template_status"),
    templateReason: text("template_reason"),
    templateSubmittedAt: timestamp("template_submitted_at", { withTimezone: true }),
    checkedAt: timestamp("checked_at", { withTimezone: true }),
    /** When the jobs tick next asks Meta about the number and template; null: nothing to ask. */
    nextCheckAt: timestamp("next_check_at", { withTimezone: true }),
    lastError: text("last_error"),
    lastErrorAt: timestamp("last_error_at", { withTimezone: true }),
    lastTestAt: timestamp("last_test_at", { withTimezone: true }),
    connectedBy: uuid("connected_by").references(() => profiles.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("agency_otp_senders_channel_idx").on(t.channelId),
    index("agency_otp_senders_waba_idx").on(t.wabaId),
    index("agency_otp_senders_phone_idx").on(t.phoneNumberId),
    index("agency_otp_senders_due_idx").on(t.nextCheckAt).where(sql`${t.nextCheckAt} is not null`),
    check("agency_otp_senders_source_check", sql`(${t.source} = 'own' and ${t.channelId} is null and ${t.encryptedSecret} is not null) or (${t.source} = 'channel' and ${t.channelId} is not null and ${t.encryptedSecret} is null)`),
    check("agency_otp_senders_mode_check", sql`${t.mode} in ('manual', 'embedded')`),
    check("agency_otp_senders_registration_check", sql`${t.registration} in ('done', 'pending')`),
    check("agency_otp_senders_template_status_check", sql`${t.templateStatus} in ('PENDING', 'APPROVED', 'REJECTED', 'PAUSED', 'DISABLED')`),
  ],
);
