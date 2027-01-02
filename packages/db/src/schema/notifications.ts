import { sql } from "drizzle-orm";
import { boolean, check, foreignKey, index, integer, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { conversations } from "./conversations";
import { agencies, profiles, subAccounts } from "./tenancy";

/**
 * The notification types people can switch on or off, with what each does until someone chooses. Seeded from
 * packages/core/src/notification-types.ts (the one list; a test checks they match); nobody writes it from the app.
 */
export const notificationTypes = pgTable("notification_types", {
  key: text("key").primaryKey(),
  push: boolean("push").notNull().default(true),
  email: boolean("email").notNull().default(true),
  inApp: boolean("in_app").notNull().default(true),
});

/**
 * In-app alerts for the team (one row per person), e.g. "Your WhatsApp (QR) number was unlinked". Each is shown in the
 * app until read and, when `email` is on, emailed once by the every-minute tick. Written only by server functions
 * (app.notify_team); people read and mark their own.
 */
export const teamNotifications = pgTable(
  "team_notifications",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    agencyId: uuid("agency_id").notNull(),
    subAccountId: uuid("sub_account_id").notNull(),
    userId: uuid("user_id")
      .notNull()
      .references(() => profiles.id, { onDelete: "cascade" }),
    /**
     * What it's about: "whatsapp_qr_unlinked" (a WhatsApp (QR) number was unlinked or lost its connection), and the
     * social planner's "social_post_failed", "social_approval_requested" and "social_approval_decided", and
     * "note_mention" (someone @mentioned this person in an internal note in Conversations), "doc_mention" (in a doc
     * comment), "doc_comment" (a new comment on a doc they made, or a reply in a thread they're in) and
     * "assignment_submitted" (a student handed in a course assignment that waits for review, 1150) and "onboarding_complete"
     * (a managed client finished onboarding: intake submitted and every required step done; docs/ONBOARDING-REVAMP.md
     * "Onboarding lock") and "intake_submitted" (a client submitted their onboarding form; the agency's address and
     * its alert emails get the email instead, see agencyAlertSettings) and "community_reward" (a member earned a points
     * reward of type 'notify_team', docs/COMMUNITY.md "Points rewards") and "conversation_message" (a contact wrote in
     * Conversations; docs/PUSH.md "Who gets a contact's messages"): one row per person and conversation, updated by each
     * new message, never emailed or audited.
     */
    kind: text("kind").notNull(),
    /**
     * The notification type (notification_types) whose settings decided how this one is sent: the kind, or for messages
     * "message_whatsapp" and the like. Set by app.team_notification_settings, which also turns `email` off or on, marks
     * it `pushed_at` when push is off, and drops the row when everything is off.
     */
    type: text("type").references(() => notificationTypes.key),
    /** Shown in the app (off: only pushed or emailed, as the person chose). */
    inApp: boolean("in_app").notNull().default(true),
    title: text("title").notNull(),
    body: text("body").notNull(),
    /** A path in the app ("/s/<account>/conversations/channels"): the button in the alert and the email. */
    link: text("link"),
    /** "conversation_message" only: the conversation, and how many messages came in since the person last read it. */
    conversationId: uuid("conversation_id"),
    messageCount: integer("message_count").notNull().default(0),
    email: boolean("email").notNull().default(true),
    emailedAt: timestamp("emailed_at", { withTimezone: true }),
    /** When the every-minute tick sent it to the person's devices as a push notification (docs/PUSH.md). */
    pushedAt: timestamp("pushed_at", { withTimezone: true }),
    readAt: timestamp("read_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "team_notifications_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    foreignKey({ name: "team_notifications_conversation_fk", columns: [t.conversationId, t.subAccountId], foreignColumns: [conversations.id, conversations.subAccountId] }).onDelete("cascade"),
    uniqueIndex("team_notifications_conversation_key").on(t.conversationId, t.userId).where(sql`${t.conversationId} is not null`),
    check("team_notifications_conversation_check", sql`(${t.kind} = 'conversation_message') = (${t.conversationId} is not null)`),
    check("team_notifications_link_check", sql`${t.link} is null or ${t.link} like '/%'`),
    index("team_notifications_user_idx").on(t.userId, t.subAccountId, t.createdAt.desc()).where(sql`${t.readAt} is null`),
    index("team_notifications_email_idx").on(t.createdAt).where(sql`${t.email} and ${t.emailedAt} is null`),
    index("team_notifications_push_idx").on(t.createdAt).where(sql`${t.pushedAt} is null`),
  ],
);

/**
 * An account's default notification settings (docs/PUSH.md "Notification settings"): what the agency set for it
 * (`level` agency) and what the account changed for its own team (`account`, which wins). Null follows the next level.
 */
export const notificationDefaults = pgTable(
  "notification_defaults",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    agencyId: uuid("agency_id").notNull(),
    subAccountId: uuid("sub_account_id").notNull(),
    level: text("level").notNull(),
    type: text("type")
      .notNull()
      .references(() => notificationTypes.key, { onDelete: "cascade" }),
    push: boolean("push"),
    email: boolean("email"),
    inApp: boolean("in_app"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "notification_defaults_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    uniqueIndex("notification_defaults_key").on(t.subAccountId, t.level, t.type),
    check("notification_defaults_level_check", sql`${t.level} in ('agency', 'account')`),
  ],
);

/** A person's own notification settings, in every account they're on. Personal: each person sees and changes only theirs. */
export const notificationPreferences = pgTable(
  "notification_preferences",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => profiles.id, { onDelete: "cascade" }),
    type: text("type")
      .notNull()
      .references(() => notificationTypes.key, { onDelete: "cascade" }),
    push: boolean("push"),
    email: boolean("email"),
    inApp: boolean("in_app"),
    /** Off: a type with a sound of its own in the phone app (a sale) arrives with the ordinary one. Null is on. */
    sound: boolean("sound"),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.type] })],
);

/**
 * Where an agency's alert emails go (docs/ONBOARDING-REVAMP.md "Intake submitted alert"): besides the agency's own
 * address (its support email, else its owners), these extra addresses get them too, e.g. "a client submitted their
 * onboarding form". Agency members read it; owners change it. Addresses are checked and tidied by a trigger
 * (app.agency_alert_settings_clean): lower case, no repeats, at most 10.
 */
export const agencyAlertSettings = pgTable(
  "agency_alert_settings",
  {
    agencyId: uuid("agency_id")
      .primaryKey()
      .references(() => agencies.id, { onDelete: "cascade" }),
    emails: text("emails").array().notNull().default(sql`'{}'::text[]`),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [check("agency_alert_settings_emails_check", sql`cardinality(${t.emails}) <= 10`)],
);

/**
 * Push notifications on a person's devices (docs/PUSH.md): one row per browser or installed app that allowed them.
 * Personal, like a person's own calendar: each person sees and removes only their own devices. Saved through
 * app.push_subscribe (a device moving to another person on the same browser takes the endpoint with it).
 */
export const pushSubscriptions = pgTable(
  "push_subscriptions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => profiles.id, { onDelete: "cascade" }),
    /** The push service's address for this device (https, one of the browsers' push services). */
    endpoint: text("endpoint").notNull().unique(),
    /** The device's public key and auth secret (base64url), for encrypting what we send. */
    p256dh: text("p256dh").notNull(),
    auth: text("auth").notNull(),
    /** "Chrome on Android" and the like, so people can tell their devices apart. */
    label: text("label").notNull().default("This device"),
    failures: integer("failures").notNull().default(0),
    lastSentAt: timestamp("last_sent_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("push_subscriptions_user_idx").on(t.userId),
    check("push_subscriptions_endpoint_check", sql`${t.endpoint} like 'https://%' and length(${t.endpoint}) <= 1000`),
    check("push_subscriptions_keys_check", sql`length(${t.p256dh}) between 80 and 100 and length(${t.auth}) between 16 and 32`),
    check("push_subscriptions_label_check", sql`length(${t.label}) between 1 and 80`),
  ],
);

/**
 * The ASR CRM phone app's push addresses (docs/MOBILE-APP.md): one row per phone, an APNs device token (iOS) or an FCM
 * registration token (Android). Personal, like push_subscriptions: each person sees and removes only their own. Saved
 * through app.device_push_register (a phone that changes hands takes its token with it); a token Apple or Google says is
 * gone is turned off (`disabled_at`) and comes back on when the app registers it again.
 */
export const devicePushTokens = pgTable(
  "device_push_tokens",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => profiles.id, { onDelete: "cascade" }),
    platform: text("platform").notNull(),
    /** Who delivers it: "apns" for iOS, "fcm" for Android. */
    pushProvider: text("push_provider").notNull(),
    token: text("token").notNull().unique(),
    /** The iPhone's PushKit token, for calls that ring on the lock screen (CallKit). It can die apart from `token`. */
    voipToken: text("voip_token"),
    voipFailures: integer("voip_failures").notNull().default(0),
    voipDisabledAt: timestamp("voip_disabled_at", { withTimezone: true }),
    /** How this install rings for calls: 0 shows an ordinary notification, 1 and up rings by itself (NATIVE_CALLS_VERSION). */
    callVersion: integer("call_version").notNull().default(0),
    /** The last call this phone itself answered or declined, so it isn't told to stop ringing for it. */
    callDone: uuid("call_done"),
    /** This install of the app (a random id kept in its cookie), so a new token replaces the phone's old one. */
    deviceId: text("device_id"),
    appVersion: text("app_version"),
    /** What the app's icon badge shows; back to 0 when the app is opened. */
    badgeCount: integer("badge_count").notNull().default(0),
    failures: integer("failures").notNull().default(0),
    lastSentAt: timestamp("last_sent_at", { withTimezone: true }),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
    disabledAt: timestamp("disabled_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("device_push_tokens_user_idx").on(t.userId).where(sql`${t.disabledAt} is null`),
    index("device_push_tokens_device_idx").on(t.deviceId),
    check("device_push_tokens_provider_check", sql`(${t.platform} = 'ios' and ${t.pushProvider} = 'apns') or (${t.platform} = 'android' and ${t.pushProvider} = 'fcm')`),
    check("device_push_tokens_token_check", sql`length(${t.token}) between 32 and 2000`),
    check("device_push_tokens_voip_check", sql`${t.voipToken} is null or (${t.platform} = 'ios' and length(${t.voipToken}) between 32 and 400)`),
    check("device_push_tokens_device_check", sql`(${t.deviceId} is null or length(${t.deviceId}) <= 100) and (${t.appVersion} is null or length(${t.appVersion}) <= 40)`),
  ],
);

/** Where the push tick had read new messages up to (one row). Unused since conversation_message alerts. */
export const pushState = pgTable("push_state", {
  id: integer("id").primaryKey().default(1),
  messagesUntil: timestamp("messages_until", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [check("push_state_one_row", sql`${t.id} = 1`)]);
