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
  { key: "team", label: "Team and comments" },
  { key: "social", label: "Social posts" },
  { key: "learning", label: "Courses and community" },
  { key: "account", label: "Account" },
] as const;
export type NotificationGroup = (typeof NOTIFICATION_GROUPS)[number]["key"];

export type NotificationType = {
  key: string;
  group: NotificationGroup;
  label: string;
  description: string;
  /** What happens until the agency, the account or the person chooses otherwise. */
  defaults: ChannelSwitches;
};

const ALL: ChannelSwitches = { push: true, email: true, inApp: true };
const NO_EMAIL: ChannelSwitches = { push: true, email: false, inApp: true };

export const NOTIFICATION_TYPES: readonly NotificationType[] = [
  { key: "message_whatsapp", group: "messages", label: "WhatsApp messages", description: "A contact writes to you on WhatsApp.", defaults: NO_EMAIL },
  { key: "message_email", group: "messages", label: "Emails from contacts", description: "A contact sends or replies to an email.", defaults: NO_EMAIL },
  { key: "message_social", group: "messages", label: "Facebook and Instagram messages", description: "A contact writes on Facebook or Instagram.", defaults: NO_EMAIL },
  { key: "message_other", group: "messages", label: "Website chat and SMS", description: "A contact writes in your website chat or by SMS.", defaults: NO_EMAIL },
  { key: "note_mention", group: "team", label: "Mentions in notes", description: "A teammate mentions you in a note.", defaults: ALL },
  { key: "doc_mention", group: "team", label: "Mentions in docs and sheets", description: "A teammate mentions you in a comment.", defaults: ALL },
  { key: "doc_comment", group: "team", label: "Comments on your docs and sheets", description: "A new comment on your file, or a reply in your thread.", defaults: ALL },
  { key: "social_approval_requested", group: "social", label: "Post waiting for approval", description: "A social post needs your approval.", defaults: ALL },
  { key: "social_approval_decided", group: "social", label: "Post approved or sent back", description: "Someone decided on your social post.", defaults: ALL },
  { key: "social_post_failed", group: "social", label: "Post didn't go out", description: "A social post failed to publish.", defaults: ALL },
  { key: "assignment_submitted", group: "learning", label: "Assignments handed in", description: "A student's assignment is waiting for review.", defaults: ALL },
  { key: "community_reward", group: "learning", label: "Community rewards", description: "A member earned a reward your team gives.", defaults: ALL },
  { key: "whatsapp_qr_unlinked", group: "account", label: "WhatsApp number stopped working", description: "A linked number was unlinked or lost its connection.", defaults: ALL },
  { key: "intake_submitted", group: "account", label: "Onboarding form submitted", description: "A client sent their onboarding form. The agency's alert emails get it too.", defaults: NO_EMAIL },
  { key: "onboarding_complete", group: "account", label: "Onboarding finished", description: "A client finished all onboarding steps.", defaults: ALL },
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
