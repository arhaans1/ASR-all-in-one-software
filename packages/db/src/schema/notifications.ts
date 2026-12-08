import { sql } from "drizzle-orm";
import { boolean, check, foreignKey, index, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { profiles, subAccounts } from "./tenancy";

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
     * comment) and "doc_comment" (a new comment on a doc they made, or a reply in a thread they're in).
     */
    kind: text("kind").notNull(),
    title: text("title").notNull(),
    body: text("body").notNull(),
    /** A path in the app ("/s/<account>/conversations/channels"): the button in the alert and the email. */
    link: text("link"),
    email: boolean("email").notNull().default(true),
    emailedAt: timestamp("emailed_at", { withTimezone: true }),
    readAt: timestamp("read_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "team_notifications_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    check("team_notifications_kind_check", sql`${t.kind} in ('whatsapp_qr_unlinked', 'social_post_failed', 'social_approval_requested', 'social_approval_decided', 'note_mention', 'doc_mention', 'doc_comment')`),
    check("team_notifications_link_check", sql`${t.link} is null or ${t.link} like '/%'`),
    index("team_notifications_user_idx").on(t.userId, t.subAccountId, t.createdAt.desc()).where(sql`${t.readAt} is null`),
    index("team_notifications_email_idx").on(t.createdAt).where(sql`${t.email} and ${t.emailedAt} is null`),
  ],
);
