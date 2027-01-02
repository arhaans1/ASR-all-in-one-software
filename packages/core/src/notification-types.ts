/**
 * Every kind of notification a person can switch on or off (docs/PUSH.md "Notification settings"). This list is the
 * one place a type is described: the settings screens, the MCP tools and the database (`notification_types`, seeded
 * from here by `notificationTypeSeedSql`) all read it. To add a type: add an entry, paste the seed into a migration
 * (a test checks the two match) and insert `team_notifications` rows with that kind.
 */

export const NOTIFICATION_CHANNELS = ["push", "email", "inApp"] as const;
export type NotificationChannel = (typeof NOTIFICATION_CHANNELS)[number];
export type ChannelSwitches = Record<NotificationChannel, boolean>;
/** A person's or an account's own choices; null or missing follows the next level. */
export type ChannelChoices = Partial<Record<NotificationChannel, boolean | null>>;

export const CHANNEL_LABELS: Record<NotificationChannel, string> = { push: "Push", email: "Email", inApp: "In app" };

export const NOTIFICATION_GROUPS = [
  { key: "messages", label: "Messages" },
  { key: "leads", label: "Appointments and forms" },
  { key: "sales", label: "Sales and payments" },
  { key: "deals", label: "Deals and tasks" },
  { key: "team", label: "Team and comments" },
  { key: "social", label: "Social posts" },
  { key: "learning", label: "Courses and community" },
  { key: "account", label: "Account" },
] as const;
export type NotificationGroup = (typeof NOTIFICATION_GROUPS)[number]["key"];

/** Sounds of their own in the phone app, bundled with it (docs/MOBILE-APP.md). */
export type PushSound = "sale";
export type NotificationType = {
  key: string;
  group: NotificationGroup;
  label: string;
  description: string;
  /** What happens until the agency, the account or the person chooses otherwise. */
  defaults: ChannelSwitches;
  /** In app: what its link says. */
  linkLabel?: string;
  /** Good to know rather than something to fix: shown in app in the short "updates" list, not as a warning. */
  update?: boolean;
  /** A push on the phone app plays this sound of its own (push-native.ts); each person can switch it off. */
  sound?: PushSound;
};

const ALL: ChannelSwitches = { push: true, email: true, inApp: true };
const NO_EMAIL: ChannelSwitches = { push: true, email: false, inApp: true };

export const NOTIFICATION_TYPES: readonly NotificationType[] = [
  { key: "message_whatsapp", group: "messages", label: "WhatsApp messages", description: "A contact writes to you on WhatsApp.", defaults: NO_EMAIL },
  { key: "message_email", group: "messages", label: "Emails from contacts", description: "A contact sends or replies to an email.", defaults: NO_EMAIL },
  { key: "message_social", group: "messages", label: "Facebook and Instagram messages", description: "A contact writes on Facebook or Instagram.", defaults: NO_EMAIL },
  { key: "message_other", group: "messages", label: "Website chat and SMS", description: "A contact writes in your website chat or by SMS.", defaults: NO_EMAIL },
  { key: "appointment_booked", group: "leads", label: "Appointment booked", description: "Someone books with you or your contact.", defaults: NO_EMAIL, update: true },
  { key: "appointment_rescheduled", group: "leads", label: "Appointment moved", description: "A booking moves to a new time.", defaults: NO_EMAIL, update: true },
  { key: "appointment_cancelled", group: "leads", label: "Appointment cancelled", description: "A booking is cancelled.", defaults: NO_EMAIL, update: true },
  { key: "appointment_no_show", group: "leads", label: "No-show", description: "Someone is marked as not having come.", defaults: NO_EMAIL, update: true },
  { key: "form_submitted", group: "leads", label: "New form submission", description: "Someone fills in one of your forms.", defaults: NO_EMAIL, update: true },
  { key: "sale", group: "sales", label: "New sale", description: "Someone buys: a checkout, an upsell or a new subscription.", defaults: NO_EMAIL, update: true, sound: "sale" },
  { key: "payment_received", group: "sales", label: "Payment received", description: "An invoice, renewal or instalment is paid.", defaults: NO_EMAIL, update: true },
  { key: "payment_failed", group: "sales", label: "Payment failed", description: "A renewal or instalment didn't go through.", defaults: NO_EMAIL, update: true },
  { key: "payment_refunded", group: "sales", label: "Refund made", description: "Money went back to a customer.", defaults: NO_EMAIL, update: true },
  { key: "deal_won", group: "deals", label: "Deal won", description: "A deal is won or moves to a Won stage.", defaults: NO_EMAIL, update: true },
  { key: "task_assigned", group: "deals", label: "Task assigned to you", description: "Someone gives you a task.", defaults: NO_EMAIL, update: true },
  { key: "task_due", group: "deals", label: "Task due", description: "A task of yours has reached its due time.", defaults: NO_EMAIL, update: true },
  { key: "note_mention", group: "team", label: "Mentions in notes", description: "A teammate mentions you in a note.", defaults: ALL, linkLabel: "Open the note" },
  { key: "doc_mention", group: "team", label: "Mentions in docs and sheets", description: "A teammate mentions you in a comment.", defaults: ALL, linkLabel: "Open the comment" },
  { key: "doc_comment", group: "team", label: "Comments on your docs and sheets", description: "A new comment on your file, or a reply in your thread.", defaults: ALL, linkLabel: "Open the comment" },
  { key: "social_approval_requested", group: "social", label: "Post waiting for approval", description: "A social post needs your approval.", defaults: ALL, linkLabel: "Open the post" },
  { key: "social_approval_decided", group: "social", label: "Post approved or sent back", description: "Someone decided on your social post.", defaults: ALL, linkLabel: "Open the post" },
  { key: "social_post_failed", group: "social", label: "Post didn't go out", description: "A social post failed to publish.", defaults: ALL, linkLabel: "Open the post" },
  { key: "assignment_submitted", group: "learning", label: "Assignments handed in", description: "A student's assignment is waiting for review.", defaults: ALL, linkLabel: "Review it" },
  { key: "community_reward", group: "learning", label: "Community rewards", description: "A member earned a reward your team gives.", defaults: ALL, linkLabel: "Open it" },
  { key: "whatsapp_qr_unlinked", group: "account", label: "WhatsApp number stopped working", description: "A linked number was unlinked or lost its connection.", defaults: ALL, linkLabel: "Reconnect" },
  { key: "intake_submitted", group: "account", label: "Onboarding form submitted", description: "A client sent their onboarding form. The agency's alert emails get it too.", defaults: NO_EMAIL, linkLabel: "See their responses" },
  { key: "onboarding_complete", group: "account", label: "Onboarding finished", description: "A client finished all onboarding steps.", defaults: ALL, linkLabel: "See their responses" },
];

const BY_KEY = new Map(NOTIFICATION_TYPES.map((t) => [t.key, t]));
export const notificationType = (key: string) => BY_KEY.get(key);

/** What one type does: the first level with a choice wins (the person, then the account, then the agency), else the type's default. */
export function resolveChannels(type: NotificationType, ...levels: (ChannelChoices | undefined)[]): ChannelSwitches {
  const pick = (c: NotificationChannel) => levels.find((l) => l?.[c] != null)?.[c] ?? type.defaults[c];
  return { push: pick("push"), email: pick("email"), inApp: pick("inApp") };
}

/** SQL that makes `notification_types` match this list (idempotent). Paste into a migration when the list changes. */
export function notificationTypeSeedSql(): string {
  const rows = NOTIFICATION_TYPES.map((t) => `('${t.key}', ${t.defaults.push}, ${t.defaults.email}, ${t.defaults.inApp})`).join(",\n  ");
  return `INSERT INTO public.notification_types (key, push, email, in_app) VALUES
  ${rows}
ON CONFLICT (key) DO UPDATE SET push = excluded.push, email = excluded.email, in_app = excluded.in_app;`;
}
