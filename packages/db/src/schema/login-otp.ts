import { sql } from "drizzle-orm";
import { check, index, pgTable, smallint, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { profiles } from "./tenancy";

/**
 * Passwordless sign-in with a one-time code by email or WhatsApp (docs/ARCHITECTURE.md "Sign-in codes"). Not tenant
 * data: auth records like oauth_codes. Only the server (app_service, SECURITY DEFINER functions) issues and checks
 * codes; anon and authenticated have no rights on the table.
 *
 * Only an HMAC of the code is kept (a random salt per row plus a server-side secret that never reaches the database),
 * so a database read can't be turned into codes. A row is written for every send, also for an address or number with
 * no account (user_id null, a hash nothing matches), so the limits and answers are the same either way.
 */
export const loginOtps = pgTable(
  "login_otps",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** "email" or "whatsapp". */
    channel: text("channel").notNull(),
    /**
     * "login" signs in; "verify_phone" proves a WhatsApp number before it's saved for sign-in; "invite" signs in the
     * email a pending invitation was sent to (from /login?next=/invite/… or /admin/join/…), creating the person's
     * account if they have none yet.
     */
    purpose: text("purpose").notNull(),
    /** Lower-case email, or the phone number in E.164 (+919800000000). */
    identifier: text("identifier").notNull(),
    /** The account the code signs in to (or whose number it verifies); null when no account matched. */
    userId: uuid("user_id").references(() => profiles.id, { onDelete: "cascade" }),
    codeHash: text("code_hash").notNull(),
    salt: text("salt").notNull(),
    /** Wrong codes entered; 5 locks the code. */
    attempts: smallint("attempts").notNull().default(0),
    /** HMAC of the requester's IP (the address itself isn't kept), for the per-IP limit. */
    ipHash: text("ip_hash"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    /** Used, replaced by a newer code, or locked. */
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("login_otps_identifier_idx").on(t.channel, t.identifier, t.createdAt),
    index("login_otps_ip_idx").on(t.ipHash, t.createdAt),
    index("login_otps_created_idx").on(t.createdAt),
    check("login_otps_channel_check", sql`${t.channel} IN ('email', 'whatsapp')`),
    check("login_otps_purpose_check", sql`${t.purpose} IN ('login', 'verify_phone', 'invite')`),
  ],
);

/**
 * The WhatsApp number a person signs in with (My profile → Sign-in & security), in E.164. Saved only after a code sent
 * to it was entered, so nobody can claim someone else's number. One person per number. The person reads their own row;
 * only the server's functions write it.
 */
export const loginPhones = pgTable(
  "login_phones",
  {
    userId: uuid("user_id")
      .primaryKey()
      .references(() => profiles.id, { onDelete: "cascade" }),
    phone: text("phone").notNull(),
    verifiedAt: timestamp("verified_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("login_phones_phone_key").on(t.phone), check("login_phones_phone_check", sql`${t.phone} ~ '^\\+[1-9][0-9]{7,14}$'`)],
);
