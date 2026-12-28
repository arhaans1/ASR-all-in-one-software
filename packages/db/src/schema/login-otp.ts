import { sql } from "drizzle-orm";
import { check, foreignKey, index, pgTable, smallint, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { portals } from "./courses";
import { contacts } from "./crm";
import { profiles, subAccounts } from "./tenancy";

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
 * The WhatsApp number a person signs in with (My profile → Profile, where it's also their phone for
 * the team), in E.164. One person per number. Saved by the person there (app.save_my_phone), or from the phone an invitation (or signup) was made with, when the
 * person accepts it and has no sign-in number yet (migration 1527); it never replaces a number they already have. The
 * person reads their own row; only the server's functions write it.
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

/**
 * Sign-in codes for the member portal (docs/COURSES.md "Signing in"): the members' own counterpart of login_otps.
 * Members aren't app users, so a code belongs to one portal and one contact, never to a profile, and the two kinds never
 * mix: a portal's code can't open the app, and codes asked for here don't use up the limits on /login.
 *
 * An auth record like login_otps, not something the team reads: anon and authenticated have no rights on it, only
 * app_service's app.portal_login_otp_* functions write it, and it isn't audited (that would copy the hashes). A row is
 * written for every send, also for an email that isn't a member's (contact_id null, a hash nothing matches).
 */
export const portalLoginOtps = pgTable(
  "portal_login_otps",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    agencyId: uuid("agency_id").notNull(),
    subAccountId: uuid("sub_account_id").notNull(),
    portalId: uuid("portal_id").notNull(),
    /** How the code is sent: "email" or "whatsapp" (migration 1528). */
    channel: text("channel").notNull().default("email"),
    /** Who asked: the lower-case email, as typed, or for a WhatsApp code the phone number in E.164 (+919800000000). */
    email: text("email").notNull(),
    /** The member the code signs in; null when no member of this portal has that email or number. */
    contactId: uuid("contact_id").references(() => contacts.id, { onDelete: "cascade" }),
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
    foreignKey({ name: "portal_login_otps_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    foreignKey({ name: "portal_login_otps_portal_fk", columns: [t.portalId, t.subAccountId], foreignColumns: [portals.id, portals.subAccountId] }).onDelete("cascade"),
    index("portal_login_otps_email_idx").on(t.portalId, t.email, t.createdAt),
    index("portal_login_otps_ip_idx").on(t.ipHash, t.createdAt),
    index("portal_login_otps_created_idx").on(t.createdAt),
    index("portal_login_otps_contact_idx").on(t.contactId),
    check("portal_login_otps_channel_check", sql`${t.channel} IN ('email', 'whatsapp')`),
  ],
);

/**
 * Phone numbers that can't sign in to the member portal with a WhatsApp code (docs/COURSES.md "WhatsApp codes"). Public
 * forms, bookings and checkouts match a contact by email and save the phone typed with it, so without this anyone who
 * knows a member's email could put their own number on that member and sign in as them. When a phone changes on a contact
 * who is already a member and no signed-in team member made the change, the new number is held here; a number the team
 * enters clears it. The contact itself is never changed or blocked.
 *
 * Server-only like portal_login_otps: written by a trigger on contacts, read by app.portal_phone_members.
 */
export const portalPhoneHolds = pgTable(
  "portal_phone_holds",
  {
    contactId: uuid("contact_id")
      .primaryKey()
      .references(() => contacts.id, { onDelete: "cascade" }),
    agencyId: uuid("agency_id").notNull(),
    subAccountId: uuid("sub_account_id").notNull(),
    /** The held number, digits with the country code (app.phone_digits). */
    phoneDigits: text("phone_digits").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "portal_phone_holds_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    index("portal_phone_holds_sub_account_idx").on(t.subAccountId),
  ],
);
