import { WEEKDAYS, type Weekday } from "./availability";
import { emailDesignSchema } from "./email-design";
import { fixedWaitDay } from "./wait-day";
import { DATE_FORMATS, FORMATTER_ACTIONS, type FormatterAction } from "./formatter";

/** Who "Notify team" can tell (any mix). */
export const NOTIFY_RECIPIENTS = ["admins", "host", "owner", "members", "emails", "phones"] as const;
export type NotifyRecipient = (typeof NOTIFY_RECIPIENTS)[number];
/** The WhatsApp fields of a new "Notify team" step. */
export const NOTIFY_WHATSAPP_DEFAULTS = {
  phones: "",
  whatsappVia: "qr" as "qr" | "api",
  whatsappNumber: "default",
  whatsappBackup: "none" as "none" | "qr" | "api",
  template: "",
  language: "en",
  params: [] as string[],
  header: "",
  urlButtons: [] as { index: number; param: string }[],
};
/** The step's recipients: the new list (empty while nobody is ticked), else the older single choice. */
export function notifyRecipients(s: { to: "admins" | "emails"; recipients?: NotifyRecipient[] }): NotifyRecipient[] {
  return s.recipients ? [...new Set(s.recipients)] : [s.to];
}

/** Numbers typed in a "Notify team" step (commas, semicolons or new lines between them; at most 10), and what isn't a number. */
export function parseNotifyPhones(raw: string): { valid: string[]; invalid: string[] } {
  const parts = [...new Set((raw ?? "").split(/[,;\n]+/).map((x) => x.replace(/\s+/g, " ").trim()).filter(Boolean))];
  const ok = (v: string) => /^\+?[0-9 ().-]{8,24}$/.test(v) && /^\d{8,15}$/.test(v.replace(/\D/g, ""));
  return { valid: parts.filter(ok).slice(0, 10), invalid: [...parts.filter((v) => !ok(v)), ...parts.filter(ok).slice(10)] };
}

export { DATE_FORMATS, FORMATTER_ACTIONS, type DateFormat, type FormatterAction } from "./formatter";
import { CUSTOM_EVENT_NAME, defaultActionSource, isValidMetaEventName, META_ACTION_SOURCES, META_IDENTITY_KEYS, type MetaActionSource, type MetaIdentityKey } from "./meta-event-schema";
import { z } from "zod";

/** Browser-safe workflow definitions: triggers and steps. */

export const TRIGGER_TYPES = {
  form_submitted: "Form submitted",
  form_started: "Started a form (first step saved)",
  form_ai_approved: "Form lead approved by AI",
  form_ai_rejected: "Form lead rejected by AI",
  appointment_booked: "Appointment booked",
  appointment_no_show: "Appointment marked no-show",
  appointment_completed: "Appointment completed (call done)",
  appointment_cancelled: "Appointment cancelled",
  appointment_rescheduled: "Appointment rescheduled (moved to another time)",
  order_paid: "Payment received",
  checkout_abandoned: "Checkout abandoned (details filled in, not paid)",
  order_refunded: "Payment refunded in full",
  subscription_renewed: "Subscription or instalment renewed",
  subscription_payment_failed: "Subscription payment failed",
  subscription_ended: "Subscription ended (cancelled or all instalments paid)",
  subscription_trial_started: "Free trial started",
  subscription_plan_changed: "Subscription plan changed (to this plan)",
  module_completed: "Course module completed",
  quiz_submitted: "Quiz submitted (passed or failed)",
  assignment_submitted: "Assignment handed in (waiting for review)",
  assignment_reviewed: "Assignment reviewed (approved or changes asked)",
  course_completed: "Course completed (every lesson done)",
  lesson_completed: "Lesson completed",
  course_started: "Course started (opened for the first time)",
  course_access_granted: "Course access granted",
  course_access_removed: "Course access removed",
  community_access_granted: "Community access granted",
  community_access_removed: "Community access removed",
  portal_login: "Signed in to the student portal",
  member_inactive: "Member inactive for X days (no portal visits or lessons)",
  lesson_watched: "Watched X% of a lesson's video",
  level_reached: "Reached a community level",
  contact_created: "Contact created",
  tag_added: "Tag added",
  tag_removed: "Tag removed",
  opportunity_stage_changed: "Deal moved to a stage (or created in it)",
  opportunity_status_changed: "Deal won, lost or abandoned (status changed)",
  opportunity_stale: "Deal stuck in a stage (no changes for X days)",
  customer_replied: "Customer replied (email or WhatsApp)",
  whatsapp_group_message: "Message in a WhatsApp group (QR)",
  email_event: "Email event (opened, clicked, bounced, spam, unsubscribed)",
  document_status_changed: "Proposal, estimate, contract or invoice accepted, signed, paid…",
  invoice_overdue: "Invoice overdue (unpaid X days after its due date)",
  task_completed: "Task completed",
  task_added: "Task added (by a team member)",
  task_due: "Task due (X minutes before, or when it's due)",
  dnd_changed: "Do not disturb turned on or off",
  note_added: "Note added (by a team member)",
  object_record: "Custom object record added or changed",
  contact_changed: "Contact changed (a field got a new value)",
  webinar_registered: "Registered for a webinar",
  webinar_attended: "Attended a webinar",
  webinar_missed: "Missed a webinar (no-show)",
  webinar_offer_clicked: "Clicked a webinar offer",
  webinar_watch_minutes: "Watched a webinar for X minutes",
  webinar_reached_pitch: "Stayed to the webinar pitch",
  webinar_left_before_pitch: "Left a webinar before the pitch",
  trigger_link_clicked: "Clicked a trigger link",
  page_visited: "Visited a page",
  website_form_submitted: "Website form submitted (HTML pages)",
  date_reminder: "Date reminder (birthday, renewal…)",
  schedule: "Scheduler (every day, week or month at a set time)",
  social_comment: "New Facebook / Instagram comment",
  social_comment_keyword: "Comment with a keyword (Facebook / Instagram)",
  social_dm: "New Facebook / Instagram DM",
  instagram_story: "Instagram story reply or mention",
  facebook_lead_form: "Facebook lead form submitted (Lead Ads)",
  inbound_webhook: "Inbound webhook (Zapier, Make, Pabbly, your website…)",
  lead_score_reached: "Lead score reached",
  review_rated: "Rated us in a review request (stars)",
  review_link_clicked: "Clicked through to the review site",
} as const;
export type TriggerType = keyof typeof TRIGGER_TYPES;

export const SCHEDULE_FREQUENCIES = ["daily", "weekly", "monthly"] as const;

/** Triggers narrowed by one course (`courseId`, null = any course). */
export const COURSE_TRIGGERS = ["course_completed", "lesson_completed", "course_started", "course_access_granted", "course_access_removed", "quiz_submitted", "assignment_submitted", "assignment_reviewed"] as const;
export const isCourseTrigger = (t: string): t is (typeof COURSE_TRIGGERS)[number] => (COURSE_TRIGGERS as readonly string[]).includes(t);

/** Several picked forms/calendars/products/webinars (empty or missing = the single id, or any). */
const refIds = z.array(z.string().min(1).max(64)).max(50).optional();

/** Social triggers (docs/SOCIAL.md): null platform / account = any; no post ids = any post. */
const socialPlatform = z.enum(["facebook", "instagram"]).nullable().default(null);
const socialAccountId = z.string().trim().max(64).nullable().default(null);
const socialPostIds = z.array(z.string().trim().regex(/^[0-9_]{1,100}$/, "Post ids are numbers (as Meta shows them)")).max(50).default([]);
export const SOCIAL_TRIGGERS = ["social_comment", "social_comment_keyword", "social_dm", "instagram_story"] as const;
export const isSocialTrigger = (t: string): t is (typeof SOCIAL_TRIGGERS)[number] => (SOCIAL_TRIGGERS as readonly string[]).includes(t);

export const triggerSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("form_submitted"), formId: z.string().nullable(), formIds: refIds }),
  /** Multi-step forms with "save the lead after the first step" on: the visitor finished step 1. */
  z.object({ type: z.literal("form_started"), formId: z.string().nullable(), formIds: refIds }),
  z.object({ type: z.literal("form_ai_approved"), formId: z.string().nullable(), formIds: refIds }),
  z.object({ type: z.literal("form_ai_rejected"), formId: z.string().nullable(), formIds: refIds }),
  z.object({ type: z.literal("appointment_booked"), calendarId: z.string().nullable(), calendarIds: refIds }),
  z.object({ type: z.literal("appointment_no_show"), calendarId: z.string().nullable(), calendarIds: refIds }),
  z.object({ type: z.literal("appointment_completed"), calendarId: z.string().nullable(), calendarIds: refIds }),
  z.object({ type: z.literal("appointment_cancelled"), calendarId: z.string().nullable(), calendarIds: refIds }),
  z.object({ type: z.literal("appointment_rescheduled"), calendarId: z.string().nullable(), calendarIds: refIds }),
  /** Every lesson in the module done. `moduleNumber` 1 = the course's first module; null = any module. */
  z.object({ type: z.literal("course_completed"), courseId: z.string().nullable() }),
  /** A student marks a lesson of the course done (each lesson). */
  z.object({ type: z.literal("lesson_completed"), courseId: z.string().nullable() }),
  /** The student opens the course in the portal for the first time. */
  z.object({ type: z.literal("course_started"), courseId: z.string().nullable() }),
  /** Access starts (added, or given back) / is removed (by the team, an automation, a refund or an ended subscription). */
  z.object({ type: z.literal("course_access_granted"), courseId: z.string().nullable() }),
  z.object({ type: z.literal("course_access_removed"), courseId: z.string().nullable() }),
  z.object({ type: z.literal("community_access_granted"), communityId: z.string().nullable() }),
  z.object({ type: z.literal("community_access_removed"), communityId: z.string().nullable() }),
  /** Every sign-in to the student portal (the emailed link or Google). */
  z.object({ type: z.literal("portal_login") }),
  /**
   * A member (with access to the course, or any member when null) hasn't visited the portal, finished a lesson or
   * watched a video for `days` days. Once per quiet spell (docs/COURSES.md "Learning automations").
   */
  z.object({ type: z.literal("member_inactive"), courseId: z.string().nullable(), days: z.coerce.number().int().min(1, "At least 1 day").max(365, "At most 365 days").default(7) }),
  /** A member's watched share of a lesson's video reaches `percent` (once per lesson). */
  z.object({ type: z.literal("lesson_watched"), courseId: z.string().nullable(), percent: z.coerce.number().int().min(1, "At least 1%").max(100, "At most 100%").default(50) }),
  /** A member's community points reach level `level` (2-20; levels as in the portal's leaderboard, gated levels included), once per level. */
  z.object({ type: z.literal("level_reached"), level: z.coerce.number().int().min(2, "Level 1 is where everyone starts").max(20, "Level 20 is the top").default(2) }),
  /** The contact picked minRating..maxRating stars on a review request's private rating page (once per request). */
  z.object({
    type: z.literal("review_rated"),
    minRating: z.coerce.number().int().min(1).max(5).default(1),
    maxRating: z.coerce.number().int().min(1).max(5).default(5),
  }),
  /** The contact went on from a review request to the review site (Google…), once per request. */
  z.object({ type: z.literal("review_link_clicked") }),
  /** Someone wrote in a WhatsApp group that's turned on (the group is the contact; the text starts with who wrote it). */
  z.object({ type: z.literal("whatsapp_group_message") }),
  /** A student handed in a lesson quiz (result null = passed or failed). The run knows {{quiz.*}}. */
  z.object({ type: z.literal("quiz_submitted"), courseId: z.string().nullable(), result: z.enum(["passed", "failed"]).nullable().default(null) }),
  /** A student handed in a lesson's assignment, or handed it in again after changes (1150). The run knows {{assignment.*}}. */
  z.object({ type: z.literal("assignment_submitted"), courseId: z.string().nullable() }),
  /** The team approved an answer or asked for changes (result null = either). The run knows {{assignment.*}}. */
  z.object({ type: z.literal("assignment_reviewed"), courseId: z.string().nullable(), result: z.enum(["approved", "changes"]).nullable().default(null) }),
  z.object({ type: z.literal("module_completed"), courseId: z.string().nullable(), moduleNumber: z.coerce.number().int().min(1).max(100).nullable() }),
  z.object({ type: z.literal("order_paid"), productId: z.string().nullable(), productIds: refIds }),
  /** The order was refunded in full (from the app or in the provider's dashboard). */
  z.object({ type: z.literal("invoice_overdue"), days: z.coerce.number().int().min(0).max(365, "At most 365 days").default(1) }),
  z.object({ type: z.literal("checkout_abandoned"), productId: z.string().nullable(), productIds: refIds, minutes: z.coerce.number().int().min(10, "At least 10 minutes").max(10080, "At most 7 days (10,080 minutes)").default(60) }),
  z.object({ type: z.literal("order_refunded"), productId: z.string().nullable(), productIds: refIds }),
  /** A later charge of a subscription or instalment plan went through (the first one is "Payment received"). */
  z.object({ type: z.literal("subscription_renewed"), productId: z.string().nullable(), productIds: refIds }),
  /** A charge failed; the provider retries it. */
  z.object({ type: z.literal("subscription_payment_failed"), productId: z.string().nullable(), productIds: refIds }),
  /** Cancelled (by you, the buyer or the provider after failed retries) or every instalment paid. */
  z.object({ type: z.literal("subscription_ended"), productId: z.string().nullable(), productIds: refIds }),
  z.object({ type: z.literal("subscription_trial_started"), productId: z.string().nullable(), productIds: refIds }),
  z.object({ type: z.literal("subscription_plan_changed"), productId: z.string().nullable(), productIds: refIds }),
  z.object({ type: z.literal("contact_created") }),
  // includeGroups: WhatsApp group contacts (tagged "wa group") start it too; off by default (0921).
  z.object({ type: z.literal("tag_added"), tag: z.string().trim().min(1, "Choose the tag").max(50), includeGroups: z.boolean().optional() }),
  z.object({ type: z.literal("tag_removed"), tag: z.string().trim().min(1, "Choose the tag").max(50), includeGroups: z.boolean().optional() }),
  /** A deal created in a stage or moved to another one; null pipeline / stage = any. */
  z.object({ type: z.literal("opportunity_stage_changed"), pipelineId: z.string().nullable(), stageId: z.string().nullable() }),
  /** A deal's status changed to `status` (null = any change; "open" = reopened); a new deal that isn't open counts too. */
  z.object({ type: z.literal("opportunity_status_changed"), pipelineId: z.string().nullable(), status: z.enum(["open", "won", "lost", "abandoned"]).nullable() }),
  /** An open deal nobody has changed (moved, renamed, value, owner, status) for `days` days; null pipeline / stage = any. Once per quiet spell. */
  z.object({ type: z.literal("opportunity_stale"), pipelineId: z.string().nullable(), stageId: z.string().nullable(), days: z.coerce.number().int().min(1, "At least 1 day").max(365).default(7) }),
  /** kind / status null = any. "paid": the payment went through (an estimate or contract paid online too). */
  z.object({
    type: z.literal("document_status_changed"),
    kind: z.enum(["proposal", "estimate", "contract", "invoice"]).nullable(),
    status: z.enum(["sent", "viewed", "accepted", "declined", "signed", "paid"]).nullable(),
  }),
  /** A contact's task marked done; assignedUserId = only tasks assigned to that person (null = anyone's). */
  z.object({ type: z.literal("task_completed"), assignedUserId: z.string().uuid().nullable() }),
  /** A team member added a task on the contact (tasks made by automations never count); optionally assigned to one person. */
  z.object({ type: z.literal("task_added"), assignedUserId: z.string().uuid().nullable() }),
  /** An open task is due in `minutesBefore` minutes (0 = when it's due); once per task and due time. {{task.*}} in the run. */
  z.object({
    type: z.literal("task_due"),
    assignedUserId: z.string().uuid().nullable(),
    minutesBefore: z.coerce.number().int().min(0).max(10080, "At most 7 days (10,080 minutes)").default(0),
  }),
  /** Do not disturb turned on or off for a channel; null channel = email or WhatsApp, null `to` = either way. */
  z.object({ type: z.literal("dnd_changed"), channel: z.enum(["email", "whatsapp"]).nullable().default(null), to: z.enum(["on", "off"]).nullable().default(null) }),
  /** A note a team member wrote on a contact (not system or automation notes); keyword = only notes containing it. */
  z.object({ type: z.literal("note_added"), keyword: z.string().trim().max(100).nullable() }),
  /** A contact field (CHANGE_FIELDS or a custom field's key) got a new value; `value` (any case) = only that new value. */
  z.object({
    type: z.literal("contact_changed"),
    field: z.string().trim().regex(/^[a-z0-9_]{1,60}$/, "Choose the field"),
    value: z.string().trim().max(200).nullable().default(null),
  }),
  /** An incoming email or WhatsApp message (Cloud API or QR) from the contact; null = either. */
  /**
   * Optional `keywords` (empty = every message): "contains" = one of them appears in the message; "exact" = the whole
   * message is one of them (any case; spaces and . ! ? at the end ignored).
   */
  z.object({
    type: z.literal("customer_replied"),
    channel: z.enum(["email", "whatsapp"]).nullable(),
    keywords: z.array(z.string().trim().min(1).max(100)).max(20).default([]),
    match: z.enum(["contains", "exact"]).default("contains"),
  }),
  /**
   * The first time a built-in email is opened / a link in it clicked. `source` picks which emails count:
   * any; broadcast (broadcastId, null = any broadcast); workflow (an automation's emails: workflowId, and stepId = one
   * "Send email" step, null = any of its emails); template (emails started from email template templateId).
   * Saved before `source` existed: only broadcastId (set = that broadcast, null = any email). See EMAIL_SOURCES.
   */
  z.object({
    type: z.literal("email_event"),
    event: z.enum(["opened", "clicked", "bounced", "complained", "unsubscribed"]).default("opened"),
    source: z.enum(["any", "broadcast", "workflow", "template"]).optional(),
    broadcastId: z.string().uuid().nullable().default(null),
    workflowId: z.string().uuid().nullable().optional(),
    stepId: z.string().trim().min(1).max(40).nullable().optional(),
    templateId: z.string().uuid().nullable().optional(),
  }),
  z.object({ type: z.literal("webinar_registered"), webinarId: z.string().nullable(), webinarIds: refIds }),
  z.object({ type: z.literal("webinar_attended"), webinarId: z.string().nullable(), webinarIds: refIds }),
  z.object({ type: z.literal("webinar_missed"), webinarId: z.string().nullable(), webinarIds: refIds }),
  z.object({ type: z.literal("webinar_offer_clicked"), webinarId: z.string().nullable(), webinarIds: refIds }),
  /** Fires once when the contact's watch time on the native webinar page passes `minutes`. */
  z.object({ type: z.literal("webinar_watch_minutes"), webinarId: z.string().nullable(), webinarIds: refIds, minutes: z.coerce.number().int().min(1, "Enter the minutes").max(600).default(30) }),
  /** Was still watching at the pitch moment (the webinar's pitch time, else its first offer). */
  z.object({ type: z.literal("webinar_reached_pitch"), webinarId: z.string().nullable(), webinarIds: refIds }),
  /** Watched, then left before the pitch moment (checked a few minutes after they stop watching). */
  z.object({ type: z.literal("webinar_left_before_pitch"), webinarId: z.string().nullable(), webinarIds: refIds }),
  z.object({ type: z.literal("trigger_link_clicked"), linkId: z.string().nullable() }),
  z.object({ type: z.literal("page_visited"), pageId: z.string().nullable() }),
  /**
   * A record of the object (null = any custom object) linked to the contact ("added") or a linked record changed
   * ("changed"; `field` = only that field's key, "$name" = the record's name, null = any change). {{record.*}} in the run.
   */
  z.object({
    type: z.literal("object_record"),
    objectId: z.string().uuid().nullable().default(null),
    event: z.enum(["added", "changed"]).default("added"),
    field: z.string().trim().regex(/^(\$name|[a-z0-9_]{1,40})$/, "Choose the field").nullable().default(null),
  }),
  z.object({ type: z.literal("website_form_submitted") }),
  /** Another app posts to this workflow's own URL (/api/hooks/workflows/<key>, made when the trigger is saved). */
  z.object({ type: z.literal("inbound_webhook") }),
  /** The contact's lead score went from below `score` to `score` or more (fires again only after it drops below and rises again). */
  z.object({ type: z.literal("lead_score_reached"), score: z.coerce.number().int().min(-100000).max(100000).default(50) }),
  /** Daily from `hour` (client's time zone): contacts whose date field is `offsetDays` away (−1 = the day before); `annual` every year. */
  z.object({
    type: z.literal("date_reminder"),
    field: z.string().trim().regex(/^[a-z0-9_]{0,60}$/, "Choose a date field").default(""),
    offsetDays: z.coerce.number().int().min(-365).max(365).default(0),
    annual: z.boolean().default(true),
    hour: z.coerce.number().int().min(0).max(23).default(9),
  }),
  /**
   * On a schedule in the client's time zone (app.run_schedule_triggers, 0339): every day, on the `weekdays`, or on
   * `dayOfMonth` (the month's last day when it's shorter), at `time`; for every contact, or those with any of `tags`.
   */
  z.object({
    type: z.literal("schedule"),
    frequency: z.enum(SCHEDULE_FREQUENCIES).default("weekly"),
    weekdays: z.array(z.enum(WEEKDAYS)).max(7).default(["mon"]),
    dayOfMonth: z.coerce.number().int().min(1).max(31).default(1),
    time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Enter a time like 09:00").default("09:00"),
    tags: z.array(z.string().trim().min(1).max(100)).max(20).default([]),
  }).refine((t) => t.frequency !== "weekly" || t.weekdays.length > 0, { message: "Pick at least one day", path: ["weekdays"] }),
  /** A comment on one of the account's Facebook Page or Instagram posts (optionally only these posts). */
  z.object({ type: z.literal("social_comment"), platform: socialPlatform, accountId: socialAccountId, postIds: socialPostIds }),
  /** A comment containing one of the keywords (case-insensitive; "price" also matches "prices"). */
  z.object({
    type: z.literal("social_comment_keyword"),
    platform: socialPlatform,
    accountId: socialAccountId,
    postIds: socialPostIds,
    keywords: z.array(z.string().trim().min(1).max(100)).min(1, "Add at least one keyword").max(20),
  }),
  /** A Messenger or Instagram Direct message (story replies and mentions have their own trigger). */
  z.object({ type: z.literal("social_dm"), platform: socialPlatform, accountId: socialAccountId }),
  /** Someone replied to the Instagram account's story, or mentioned it in theirs; null kind = either. */
  z.object({ type: z.literal("instagram_story"), accountId: socialAccountId, kind: z.enum(["story_reply", "story_mention"]).nullable().default(null) }),
  /** A Facebook Lead Ads form was submitted on the Page (null account = any Page; no form ids = any form). */
  z.object({ type: z.literal("facebook_lead_form"), accountId: socialAccountId, formIds: z.array(z.string().trim().regex(/^[0-9]{1,30}$/, "Form ids are numbers (as Meta shows them)")).max(50).default([]) }),
]);

/** Triggers that can be narrowed to one product. */
export const PRODUCT_TRIGGERS = ["order_paid", "order_refunded", "subscription_renewed", "subscription_payment_failed", "subscription_ended", "subscription_trial_started", "subscription_plan_changed"] as const;
export const isProductTrigger = (t: string): t is (typeof PRODUCT_TRIGGERS)[number] => (PRODUCT_TRIGGERS as readonly string[]).includes(t);

/** Triggers that can be narrowed to calendars. */
export const APPOINTMENT_TRIGGERS = ["appointment_booked", "appointment_no_show", "appointment_completed", "appointment_cancelled", "appointment_rescheduled"] as const;
export const isAppointmentTrigger = (t: string): t is (typeof APPOINTMENT_TRIGGERS)[number] => (APPOINTMENT_TRIGGERS as readonly string[]).includes(t);

/** Triggers that can be narrowed to one webinar. */
export const WEBINAR_TRIGGERS = ["webinar_registered", "webinar_attended", "webinar_missed", "webinar_offer_clicked", "webinar_watch_minutes", "webinar_reached_pitch", "webinar_left_before_pitch"] as const;
export const isWebinarTrigger = (t: string): t is (typeof WEBINAR_TRIGGERS)[number] => (WEBINAR_TRIGGERS as readonly string[]).includes(t);
export type WorkflowTrigger = z.infer<typeof triggerSchema>;

/** The key a trigger narrows by (forms, calendars, products or webinars), if any. */
export function triggerRefKey(t: WorkflowTrigger): "formId" | "calendarId" | "productId" | "webinarId" | null {
  for (const k of ["formId", "calendarId", "productId", "webinarId"] as const) if (k in t) return k;
  return null;
}

/** The ids a trigger is narrowed to: the list, else the single id; [] = any. */
export const EMAIL_SOURCES = {
  any: "Any email",
  broadcast: "A broadcast",
  workflow: "An automation email / email sequence",
  template: "An email template",
} as const;
export type EmailSource = keyof typeof EMAIL_SOURCES;

/** Which emails an "Email opened or link clicked" trigger counts (triggers saved before `source` have only broadcastId). */
export function emailEventSource(t: { source?: EmailSource; broadcastId?: string | null }): EmailSource {
  return t.source ?? (t.broadcastId ? "broadcast" : "any");
}

export function triggerRefs(t: WorkflowTrigger): string[] {
  const k = triggerRefKey(t);
  if (!k) return [];
  const r = t as Record<string, unknown>;
  const list = r[`${k}s`];
  if (Array.isArray(list) && list.length) return list as string[];
  return typeof r[k] === "string" && r[k] ? [r[k] as string] : [];
}

/** Store picked ids both ways: the list, and the single id when exactly one is picked (older readers). */
export function withTriggerRefs<T extends WorkflowTrigger>(t: T, ids: string[]): T {
  const k = triggerRefKey(t);
  if (!k) return t;
  const uniq = [...new Set(ids.filter(Boolean))];
  return { ...t, [k]: uniq.length === 1 ? uniq[0] : null, [`${k}s`]: uniq } as T;
}

export const EXIT_GOALS = {
  appointment_booked: "They book an appointment",
  order_paid: "They pay",
  replied: "They reply (WhatsApp or email)",
  tag_added: "They get a tag",
  form_submitted: "They submit a form",
} as const;
/** A Goal event step's goal, as words ("Goal: they book an appointment"). */
export const GOAL_WORDS: Record<keyof typeof EXIT_GOALS, string> = { appointment_booked: "they book an appointment", order_paid: "they pay", replied: "they reply", tag_added: "they get the tag", form_submitted: "they submit a form" };
export const exitGoalSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("appointment_booked") }),
  z.object({ type: z.literal("order_paid") }),
  z.object({ type: z.literal("replied") }),
  z.object({ type: z.literal("tag_added"), tag: z.string().trim().min(1, "Choose the tag").max(50) }),
  z.object({ type: z.literal("form_submitted") }),
]);
export type ExitGoal = z.infer<typeof exitGoalSchema>;

/**
 * A workflow's "Time window" (docs/AUTOMATIONS-MCP.md): its email and WhatsApp steps only send on these days between
 * from and to in the client account's time zone; one reached outside it waits until the window opens.
 */
export const sendWindowSchema = z
  .object({
    days: z.array(z.enum(WEEKDAYS)).min(1, "Pick at least one day for the time window").max(7),
    from: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use a time like 09:00").default("09:00"),
    to: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$|^24:00$/, "Use a time like 18:00").default("18:00"),
  })
  .refine((w) => w.from < w.to, { path: ["to"], message: "The time window must end after it starts" });
export type SendWindow = z.infer<typeof sendWindowSchema>;
/** The steps a time window holds back. */
export const WINDOWED_STEPS = new Set(["send_email", "send_whatsapp", "send_whatsapp_template"]);

export const STOP_CONDITIONS = {
  booked: "they've booked an appointment",
  paid: "they've paid",
  replied: "they've replied",
  has_tag: "they have the tag",
  missing_tag: "they don't have the tag",
} as const;

/** "Custom webhook" step: the methods it can use, and headers it can't set (the request itself decides them). */
export const CUSTOM_WEBHOOK_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;
const RESERVED_HEADERS = new Set(["host", "content-length", "connection", "transfer-encoding", "keep-alive", "upgrade", "te", "trailer", "expect", "proxy-authorization", "proxy-connection"]);
export const isReservedHeader = (name: string) => RESERVED_HEADERS.has(name.trim().toLowerCase());

/** What an "Edit conversation" step can do to the contact's conversation. */
export const CONVERSATION_ACTIONS = { read: "Mark as read", unread: "Mark as unread", star: "Star", unstar: "Remove the star", close: "Close", open: "Reopen" } as const;
export type ConversationAction = keyof typeof CONVERSATION_ACTIONS;

/** What a "Manual action" step asks the team to do (docs/AUTOMATIONS-MCP.md "Manual actions"). */
export const MANUAL_ACTION_KINDS = ["call", "whatsapp", "email", "other"] as const;
export type ManualActionKind = (typeof MANUAL_ACTION_KINDS)[number];
export const MANUAL_ACTION_LABELS: Record<ManualActionKind, string> = { call: "Manual call", whatsapp: "Manual WhatsApp", email: "Manual email", other: "Manual action" };

export const STEP_TYPES = {
  wait: "Wait",
  wait_event: "Wait until event time",
  wait_window: "Wait for a time window",
  wait_until: "Wait until they reply, book, pay… (or time runs out)",
  drip: "Drip (let contacts through in batches)",
  register_webinar: "Register for webinar",
  send_email: "Send email",
  send_whatsapp: "Send WhatsApp message",
  send_whatsapp_template: "Send WhatsApp template",
  add_tag: "Add tag",
  remove_tag: "Remove tag",
  create_opportunity: "Create deal",
  move_opportunity: "Move deal to stage",
  set_opportunity_status: "Set deal status",
  update_opportunity: "Update deal (name, value, owner)",
  remove_opportunity: "Remove deal",
  update_appointment: "Update appointment status (showed, no-show, cancelled)",
  update_field: "Update contact field",
  number_math: "Math operation (number field)",
  formatter: "Formatter (text, number, date)",
  assign_owner: "Assign owner",
  remove_owner: "Remove owner",
  delete_contact: "Delete contact",
  edit_conversation: "Edit conversation (read, unread, star, close…)",
  set_conversation_ai: "AI replies on / off (for this contact)",
  set_dnd: "Set Do not disturb",
  add_note: "Add note",
  create_task: "Create task",
  manual_action: "Manual action (call, WhatsApp, email): wait for the team",
  notify_team: "Notify team",
  grant_course: "Give course access",
  grant_community: "Give community access",
  revoke_course: "Remove course access",
  revoke_community: "Remove community access",
  request_review: "Ask for a review",
  adjust_score: "Change lead score",
  stop_if: "Stop if…",
  start_workflow: "Start another automation",
  end_workflow: "End another automation",
  go_to: "Go to step",
  goal: "Goal event (jump here when they reach a goal)",
  update_custom_value: "Update custom value",
  save_object_record: "Create or update custom object record",
  ai_prompt: "Ask AI (your own AI key)",
  if_else: "If / else",
  webhook: "Send webhook",
  custom_webhook: "Custom webhook (method, headers, body; use the response)",
  meta_event: "Send Meta event",
  social_reply_comment: "Reply to the comment (Facebook / Instagram)",
  social_private_reply: "Private reply to the commenter (DM)",
  social_send_dm: "Send a Facebook / Instagram DM",
} as const;
export type StepType = keyof typeof STEP_TYPES;

/** What an If / else step can check (tags and goals since the contact entered, contact fields). */
export const BRANCH_CONDITIONS = {
  has_tag: "they have the tag",
  missing_tag: "they don't have the tag",
  booked: "they've booked an appointment",
  paid: "they've paid",
  replied: "they've replied",
  has_email: "they have an email address",
  has_phone: "they have a phone number",
  field_equals: "a field equals",
  field_not_empty: "a field is filled in",
  field_at_least: "a number field is at least",
  field_contains: "a field contains",
  dnd_on: "Do not disturb is on",
  in_stage: "they have an open deal in a stage",
  has_course: "they have access to a course",
  has_community: "they're in a community",
  deal_status: "they have a deal that's open, won, lost or abandoned",
  opened_email: "they opened this automation's email",
  clicked_email: "they clicked a link in this automation's email",
  random: "a random split (A/B test)",
} as const;
export type BranchCondition = keyof typeof BRANCH_CONDITIONS;
/** Standard contact fields an If / else can compare (custom fields use their key). */
export const BRANCH_FIELDS = { first_name: "First name", last_name: "Last name", email: "Email", phone: "Phone", company_name: "Company", source: "Source", lead_score: "Lead score" } as const;

const id = z.string().min(1).max(40);
const simpleSteps = [
  z.object({ id, type: z.literal("wait"), amount: z.coerce.number().int().min(1).max(365), unit: z.enum(["minutes", "hours", "days"]) }),
  /** `design`: a designed (HTML) email; `body` then holds its text version. */
  /** templateId: the email template it started from ("Email opened or link clicked" triggers can filter by it). */
  z.object({ id, type: z.literal("send_email"), subject: z.string().trim().min(1, "Add a subject").max(200), body: z.string().trim().min(1, "Write the email").max(10_000), design: emailDesignSchema.nullable().optional(), templateId: z.string().uuid().nullable().optional() }),
  /**
   * channel "qr": free text through the linked WhatsApp (QR), any time. channel "api": the official
   * Cloud API, either an approved template (any time) or free text (only within 24 hours of the
   * contact's last message). Steps saved before the choice existed are "api" free text.
   */
  z
    .object({
      id,
      type: z.literal("send_whatsapp"),
      channel: z.enum(["qr", "api"]).default("api"),
      body: z.string().trim().max(4096).default(""),
      template: z.string().trim().max(512).default(""),
      language: z.string().trim().max(10).default("en"),
      params: z.array(z.string().max(500)).max(10).default([]),
      /** The template's header variable, and its link-button variables (by button position). */
      header: z.string().max(500).default(""),
      urlButtons: z.array(z.object({ index: z.number().int().min(0).max(9), param: z.string().max(500) })).max(2).default([]),
      /**
       * channel "qr": which number it goes from. "auto": the conversation's number, the contact owner's, then the
       * default; "owner": the contact owner's number first; "closer": the booked closer's number first (the team member
       * the contact's appointment is assigned to, else its calendar's owner), then the contact owner's; or one number's
       * id ("this number"). Down numbers fall back.
       */
      qrFrom: z.union([z.enum(["auto", "owner", "closer"]), z.uuid()]).default("auto"),
    })
    .superRefine((s, ctx) => {
      if (s.channel === "api" && s.template) {
        if (!/^[a-z0-9_]{1,512}$/.test(s.template)) ctx.addIssue({ code: "custom", path: ["template"], message: "Template names are lowercase with underscores, as approved in Meta" });
        if (!/^[a-z]{2}(_[A-Z]{2})?$/.test(s.language)) ctx.addIssue({ code: "custom", path: ["language"], message: "Language code like en or en_US" });
      } else if (!s.body) ctx.addIssue({ code: "custom", path: ["body"], message: "Write the message" });
    }),
  z.object({
    id,
    type: z.literal("send_whatsapp_template"),
    template: z.string().trim().regex(/^[a-z0-9_]{1,512}$/, "Template names are lowercase with underscores, as approved in Meta"),
    language: z.string().trim().regex(/^[a-z]{2}(_[A-Z]{2})?$/, "Language code like en or en_US"),
    params: z.array(z.string().max(500)).max(10),
  }),
  z.object({ id, type: z.literal("add_tag"), tag: z.string().trim().min(1, "Choose a tag").max(50) }),
  z.object({ id, type: z.literal("remove_tag"), tag: z.string().trim().min(1, "Choose a tag").max(50) }),
  z.object({
    id,
    type: z.literal("create_opportunity"),
    pipelineId: z.string().min(1, "Choose a pipeline"),
    stageId: z.string().min(1, "Choose a stage"),
    title: z.string().trim().min(1, "Name the deal").max(200),
    value: z.coerce.number().min(0).max(1e12),
  }),
  /**
   * Waits until a time relative to the contact's event: their webinar session, their next
   * appointment, a date saved in a custom value (e.g. a funnel's event start) or a fixed date.
   * If that time has already passed: skip just this wait, or also skip the messages that follow
   * until the next wait (so a late registrant doesn't get "1 day to go" after the event).
   */
  z.object({
    id,
    type: z.literal("wait_event"),
    amount: z.coerce.number().int().min(0).max(365).default(0),
    unit: z.enum(["minutes", "hours", "days"]).default("hours"),
    /** "day_of": at `time` (in `timezone`) on the day of the event, e.g. a morning-of reminder, or on a fixed date (wait-day.ts). */
    when: z.enum(["before", "after", "day_of"]).default("before"),
    /** funnel: the event start in the settings of the funnel this workflow belongs to. */
    source: z.enum(["webinar", "appointment", "custom_value", "date", "funnel"]).default("webinar"),
    /** webinar / appointment: optional webinar or calendar id (empty = latest); custom_value: its key; date: an ISO date-time (for "day_of", a date alone is enough). */
    ref: z.string().trim().max(200).default(""),
    ifPassed: z.enum(["skip", "skip_messages"]).default("skip_messages"),
    time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use a time like 09:00").default("09:00"),
    timezone: z.string().trim().max(60).default("Asia/Kolkata"),
  }),
  /**
   * Carries on only inside a time window, e.g. weekdays 09:00-18:00 in the client account's time zone: straight on
   * when it's inside, else waits until the window next opens.
   */
  z
    .object({
      id,
      type: z.literal("wait_window"),
      days: z.array(z.enum(WEEKDAYS)).min(1, "Pick at least one day").max(7),
      from: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use a time like 09:00").default("09:00"),
      to: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$|^24:00$/, "Use a time like 18:00").default("18:00"),
    })
    .refine((s) => s.from < s.to, { path: ["to"], message: "The window must end after it starts" }),
  /**
   * Lets contacts through in batches (GHL's Drip mode): at most batchSize every `every` `unit`. The first ones go
   * straight on; the rest wait for the next batch. Useful after a big import or a broadcast-style automation.
   */
  z.object({
    id,
    type: z.literal("drip"),
    batchSize: z.coerce.number().int().min(1, "At least 1 contact per batch").max(100000).default(50),
    every: z.coerce.number().int().min(1).max(720).default(1),
    unit: z.enum(["minutes", "hours", "days"]).default("hours"),
  }),
  /**
   * Waits until the contact replies, books, pays or has a tag (since this step began; a tag counts if they have it),
   * or until the time-out passes, whichever comes first. Checked every few minutes. Follow with an If / else to send
   * the two paths different ways.
   */
  z.object({
    id,
    type: z.literal("wait_until"),
    condition: z.enum(["replied", "booked", "paid", "has_tag", "opened", "clicked"]),
    tag: z.string().trim().max(50).default(""),
    /** opened / clicked: the "Send email" step whose email counts ("" = any email this run sent). */
    stepId: z.string().trim().max(40).default(""),
    amount: z.coerce.number().int().min(1).max(365),
    unit: z.enum(["minutes", "hours", "days"]),
  }),
  /** Registers the contact for a webinar's next session (live: its start time), so they get a room link and attendance is tracked. */
  z.object({ id, type: z.literal("register_webinar"), webinarId: z.string().min(1, "Choose a webinar") }),
  /**
   * Moves the contact's deal in this pipeline to a stage (creates the deal if they have none there). `forwardOnly` (on
   * unless turned off, 0852): a deal already in a later stage stays there (a buyer who registers again isn't pulled
   * back); a lost deal always moves. `markWon`: the deal is marked won as it moves.
   */
  z.object({
    id,
    type: z.literal("move_opportunity"),
    pipelineId: z.string().min(1, "Choose a pipeline"),
    stageId: z.string().min(1, "Choose a stage"),
    createIfMissing: z.boolean().default(true),
    title: z.string().trim().max(200).default("{{contact.name}}"),
    forwardOnly: z.boolean().default(true),
    markWon: z.boolean().default(false),
  }),
  /** Deletes the contact's latest deal in a pipeline ("" = any), or all of them (up to 50); `openOnly` = open deals only. */
  z.object({
    id,
    type: z.literal("remove_opportunity"),
    pipelineId: z.union([z.literal(""), z.string().uuid()]).default(""),
    all: z.boolean().default(false),
    openOnly: z.boolean().default(false),
  }),
  /** Marks the contact's latest deal in a pipeline ("" = any pipeline) open, won, lost or abandoned. */
  z.object({
    id,
    type: z.literal("set_opportunity_status"),
    pipelineId: z.string().max(40).default(""),
    status: z.enum(["open", "won", "lost", "abandoned"]),
    lostReason: z.string().trim().max(500).default(""),
  }),
  /**
   * Changes the contact's latest deal in a pipeline ("" = any; only open deals unless `openOnly` is off): its name, its
   * value (set to or add to; merge fields such as {{webhook.amount}}) and its owner. Blank name / value = keep.
   */
  z.object({
    id,
    type: z.literal("update_opportunity"),
    pipelineId: z.union([z.literal(""), z.string().uuid()]).default(""),
    openOnly: z.boolean().default(true),
    title: z.string().trim().max(200).default(""),
    value: z.string().trim().max(200).default(""),
    valueMode: z.enum(["set", "add"]).default("set"),
    owner: z.enum(["keep", "contact", "user"]).default("keep"),
    userId: z.string().max(40).default(""),
  }),
  /**
   * Sets a contact field: first_name, last_name, company_name, source or a custom field's key. `value` may use
   * merge fields and is turned into the field's type (a number, yes / no, a date…); empty clears the field.
   */
  z.object({
    id,
    type: z.literal("update_field"),
    field: z.string().trim().min(1, "Choose a field").max(60),
    value: z.string().max(5000).default(""),
  }),
  /** Adds, takes away, multiplies or divides a number / money custom field (blank counts as 0). `amount` may use merge fields. */
  z.object({
    id,
    type: z.literal("number_math"),
    field: z.string().trim().min(1, "Choose a number field").max(60),
    op: z.enum(["add", "subtract", "multiply", "divide"]),
    amount: z.string().trim().min(1, "Enter the amount").max(200),
  }),
  /**
   * Marks the contact's appointment showed (completed), no-show or cancelled: a booked one, for showed / no-show the
   * latest that has started (last 30 days), for cancelled the next one. `calendarIds` [] = any calendar (or the ones an
   * appointment trigger is narrowed to). Starts "Appointment marked…" automations; a cancel removes the calendar event.
   */
  z.object({
    id,
    type: z.literal("update_appointment"),
    status: z.enum(["completed", "no_show", "cancelled"]).default("completed"),
    calendarIds: z.array(z.string().min(1).max(64)).max(50).default([]),
  }),
  /**
   * Formats text, a number or a date (`input`, with merge fields) — GHL's Formatter. The result is
   * {{formatter.result}} in later steps and is saved to a contact field when `field` is set. `option` / `option2`
   * depend on the action: find / replace with, characters to keep, decimals, currency, date format, amount / unit.
   */
  z.object({
    id,
    type: z.literal("formatter"),
    action: z.enum(Object.keys(FORMATTER_ACTIONS) as [FormatterAction, ...FormatterAction[]]),
    input: z.string().max(5000).default(""),
    option: z.string().max(200).default(""),
    option2: z.string().max(200).default(""),
    field: z.string().trim().max(60).default(""),
  }),
  /** Turns Do not disturb on or off for email and / or WhatsApp (nothing is sent on a channel that's on). */
  z.object({
    id,
    type: z.literal("set_dnd"),
    channels: z.array(z.enum(["email", "whatsapp"])).min(1, "Pick email, WhatsApp or both").max(2),
    on: z.boolean().default(true),
  }),
  /** Clears the contact's owner (GHL's "Remove assigned user"). */
  z.object({ id, type: z.literal("remove_owner") }),
  /** Deletes the contact for good and ends the run (GHL's "Delete contact"). Must be the last step of its list. */
  z.object({ id, type: z.literal("delete_contact") }),
  /** Marks the contact's conversation read / unread, stars or unstars it, or closes / reopens it. */
  z.object({ id, type: z.literal("set_conversation_ai"), on: z.boolean().default(false) }),
  z.object({ id, type: z.literal("edit_conversation"), action: z.enum(Object.keys(CONVERSATION_ACTIONS) as [ConversationAction, ...ConversationAction[]]).default("read") }),
  /** Makes one of these people the contact's owner (with several, whoever owns the fewest contacts). */
  z.object({
    id,
    type: z.literal("assign_owner"),
    userIds: z.array(z.string().trim().min(1).max(40)).min(1, "Choose at least one person").max(50),
    keepExisting: z.boolean().default(true),
  }),
  /**
   * Adds a task on the contact (docs/CONTACTS.md "Tasks"), due `dueAmount` `dueUnit` after the step runs (0 = no
   * due time), given to the contact's owner, a teammate (`userId`) or nobody. Title and notes take merge fields.
   */
  z.object({
    id,
    type: z.literal("create_task"),
    title: z.string().trim().min(1, "Name the task").max(200),
    body: z.string().max(5000).default(""),
    dueAmount: z.coerce.number().int().min(0).max(365).default(1),
    dueUnit: z.enum(["minutes", "hours", "days"]).default("days"),
    assignTo: z.enum(["owner", "user", "none"]).default("owner"),
    userId: z.string().trim().max(40).default(""),
  }),
  /**
   * Manual action (docs/AUTOMATIONS-MCP.md "Manual actions"; GHL's Manual Actions): asks the team to call, WhatsApp or
   * email the contact by hand (Contacts → Manual actions) and waits until someone marks it done or skips it. Given to
   * the contact's owner, a teammate (`userId`) or anyone. Title and instructions take merge fields.
   */
  z.object({
    id,
    type: z.literal("manual_action"),
    kind: z.enum(MANUAL_ACTION_KINDS).default("call"),
    title: z.string().trim().min(1, "Say what to do").max(200),
    instructions: z.string().max(5000).default(""),
    assignTo: z.enum(["owner", "user", "none"]).default("owner"),
    userId: z.string().trim().max(40).default(""),
  }),
  /** Adds a note to the contact (merge fields work). */
  z.object({ id, type: z.literal("add_note"), body: z.string().trim().min(1, "Write the note").max(5000) }),
  /**
   * Tells the team (docs/AUTOMATIONS.md "Notify team"), e.g. "New hot lead". `recipients` is any mix of the account's
   * admins, the appointment's host, the contact's owner, chosen team members (`userIds`) and typed `emails`; older steps
   * only have `to` (admins or emails), which still works. Each person gets one message.
   */
  z.object({
    id,
    type: z.literal("notify_team"),
    to: z.enum(["admins", "emails"]).default("admins"),
    recipients: z.array(z.enum(NOTIFY_RECIPIENTS)).max(NOTIFY_RECIPIENTS.length).optional(),
    userIds: z.array(z.string().uuid()).max(20).default([]),
    emails: z.string().trim().max(1000).default(""),
    channel: z.enum(["email", "whatsapp", "both"]).default("email"),
    /** Adds the contact's name, email and phone, their latest form answers and the appointment (when there is one). */
    includeLead: z.boolean().default(false),
    subject: z.string().trim().min(1, "Add a subject").max(200),
    body: z.string().trim().min(1, "Write the message").max(5000),
    // WhatsApp (docs/AUTOMATIONS.md "Notify team on WhatsApp"), for channel whatsapp or both.
    /** Typed WhatsApp numbers (recipients: phones), separated by commas. */
    phones: z.string().trim().max(500).default(""),
    /** Sent from a number linked by QR code ("qr": normal messages) or the official WhatsApp API ("api"). Never switched on its own. */
    whatsappVia: z.enum(["qr", "api"]).default("qr"),
    /** QR: the account's default number, or one number's id. The official API has one number per account. */
    whatsappNumber: z.union([z.literal("default"), z.uuid()]).default("default"),
    /** Used only when picked here: the other way, when whatsappVia isn't connected or couldn't send. */
    whatsappBackup: z.enum(["none", "qr", "api"]).default("none"),
    /** API: an approved template (any time) and its variables; "" sends the message itself (only within 24 hours of their last message). */
    template: z.string().trim().max(512).default(""),
    language: z.string().trim().max(10).default("en"),
    params: z.array(z.string().max(500)).max(10).default([]),
    header: z.string().max(500).default(""),
    urlButtons: z.array(z.object({ index: z.number().int().min(0).max(9), param: z.string().max(500) })).max(2).default([]),
  }),
  z.object({ id, type: z.literal("grant_course"), courseId: z.string().min(1, "Choose a course") }),
  z.object({ id, type: z.literal("grant_community"), communityId: z.string().min(1, "Choose a community") }),
  z.object({ id, type: z.literal("revoke_course"), courseId: z.string().min(1, "Choose a course") }),
  z.object({ id, type: z.literal("revoke_community"), communityId: z.string().min(1, "Choose a community") }),
  /** Sends a review request (docs/REPUTATION.md) with the account's Reputation message and a private rating link. */
  z.object({ id, type: z.literal("request_review"), channel: z.enum(["email", "whatsapp_qr", "whatsapp"]).default("whatsapp_qr") }),
  /** Adds points to, takes points from, or sets the contact's lead score (whole numbers; can go below 0). */
  z.object({ id, type: z.literal("adjust_score"), mode: z.enum(["add", "subtract", "set"]).default("add"), amount: z.coerce.number().int().min(0).max(100000).default(10) }),
  z.object({ id, type: z.literal("stop_if"), condition: z.enum(["booked", "paid", "replied", "has_tag", "missing_tag"]), tag: z.string().trim().max(50) }),
  /** Starts the contact in another active automation of the account (this one carries on). */
  z.object({ id, type: z.literal("start_workflow"), workflowId: z.string().trim().min(1, "Choose the automation to start").max(40) }),
  /** Ends the contact's runs of another automation; "" = every other automation they're in. */
  z.object({ id, type: z.literal("end_workflow"), workflowId: z.string().trim().max(40).default("") }),
  /**
   * Jumps to a top-level step of this automation (back, to repeat steps, or ahead), at most `times` times per run;
   * after that the run carries on with the next step. Jumping back over a "Wait until…" starts its wait afresh.
   */
  /**
   * Sets one of the client account's custom values ({{custom_values.<key>}}, shared by every contact), e.g. the next
   * webinar date from {{webhook.date}}. Merge fields work. Skipped when the account has no value with that key.
   */
  z.object({
    id,
    type: z.literal("update_custom_value"),
    key: z.string().trim().regex(/^[a-z0-9_]{1,60}$/, "Choose the custom value"),
    value: z.string().max(5000, "Keep it under 5,000 characters").default(""),
  }),
  /**
   * Saves a record of a custom object for the contact (docs/AUTOMATIONS-MCP.md "save_object_record"): "update" changes
   * the contact's latest linked record of the object (or adds one when they have none), "create" always adds one.
   * `name` (merge fields) is the record's name: needed to add one, left as it is on an update when empty. `values` set
   * fields by key (merge fields; an empty result leaves the field alone). The record is linked to the contact.
   */
  z.object({
    id,
    type: z.literal("save_object_record"),
    objectId: z.string().trim().uuid("Choose the custom object"),
    mode: z.enum(["update", "create"]).default("update"),
    name: z.string().max(500).default(""),
    values: z
      .array(z.object({ key: z.string().trim().regex(/^[a-z0-9_]{1,40}$/, "Choose the field"), value: z.string().max(2000, "Keep each value under 2,000 characters") }))
      .max(50)
      .default([]),
  }),
  /**
   * Asks the client account's own AI (Settings → AI, or its agency's key) a question with merge fields. The answer is {{ai.answer}}
   * in later steps of the run and can be saved to a contact field (saveTo "field", target = its key) or a custom value
   * (saveTo "custom_value", target = its key). Skipped (the run carries on) with no key, at the plan's AI limit or if
   * the AI fails.
   */
  z.object({
    id,
    type: z.literal("ai_prompt"),
    prompt: z.string().trim().min(1, "Write what to ask the AI").max(4000, "Keep the prompt under 4,000 characters"),
    saveTo: z.enum(["none", "field", "custom_value"]).default("none"),
    target: z.string().trim().max(60).default(""),
  }),
  /**
   * Goal event (GHL's Goal Event, docs/AUTOMATIONS-MCP.md `goal`): when the contact reaches the goal while they're on an
   * earlier step (waiting included), they jump straight here and go on from the next step. Reached the normal way
   * without the goal: go on (continue), wait here until they reach it (wait), or end the run (end). Main steps only.
   */
  z.object({
    id,
    type: z.literal("goal"),
    goal: z.enum(Object.keys(EXIT_GOALS) as [keyof typeof EXIT_GOALS, ...(keyof typeof EXIT_GOALS)[]]),
    tag: z.string().trim().max(50).default(""),
    ifNotMet: z.enum(["continue", "wait", "end"]).default("continue"),
  }),
  z.object({ id, type: z.literal("go_to"), stepId: z.string().trim().min(1, "Choose the step to go to").max(40), times: z.coerce.number().int().min(1).max(100).default(3) }),
  /** POSTs the contact (JSON) to another system, e.g. Zapier, Make or your own server. HTTPS only. */
  z.object({
    id,
    type: z.literal("webhook"),
    url: z
      .string()
      .trim()
      .max(2000)
      .refine((v) => v === "" || /^https:\/\/[^\s/?#]+\.[^\s/?#]+/i.test(v), "Use a full https:// address"),
    /** Optional: signs the body (X-ASR-Signature: sha256=HMAC) so the receiver can check it came from us. */
    secret: z.string().max(200).default(""),
  }),
  /**
   * "Custom webhook": any method, headers and body, to a public https address; merge fields work in all of them (in
   * the address they're URL-encoded, in a JSON body JSON-escaped, in a form body URL-encoded). The response is
   * {{webhook_response.<path>}} in later steps (`http_status`, and the JSON's fields in lower case, e.g.
   * {{webhook_response.data.id}}), and `saveTo` copies response values into contact fields. If it fails, the run
   * carries on and the log says why. Header values are stored with the automation, visible to anyone who can edit it.
   */
  z
    .object({
      id,
      type: z.literal("custom_webhook"),
      method: z.enum(CUSTOM_WEBHOOK_METHODS).default("POST"),
      url: z
        .string()
        .trim()
        .max(2000)
        .refine((v) => v === "" || /^https:\/\/[^\s/?#]+\.[^\s/?#]+/i.test(v), "Use a full https:// address (merge fields can go after the host)"),
      headers: z
        .array(
          z.object({
            key: z.string().trim().regex(/^[A-Za-z0-9-]{1,64}$/, "Header names use letters, digits and -").refine((k) => !isReservedHeader(k), "That header is set by the request itself"),
            value: z.string().max(2000, "Keep header values under 2,000 characters").default(""),
          }),
        )
        .max(10, "Up to 10 headers")
        .default([]),
      contentType: z.enum(["json", "form", "text"]).default("json"),
      body: z.string().max(10000, "Keep the body under 10,000 characters").default(""),
      saveTo: z
        .array(
          z.object({
            path: z.string().trim().toLowerCase().regex(/^[a-z0-9_]+(\.[a-z0-9_]+){0,9}$/, "Use the response field's path, like data.id"),
            field: z.string().trim().min(1, "Choose the contact field").max(60),
          }),
        )
        .max(10, "Up to 10 fields")
        .default([]),
    }),
  /**
   * Sends a Conversions API event to a Meta dataset (docs/FUNNELS.md "Meta events"). `datasetId` ""
   * uses the dataset of the funnel this workflow belongs to. `value` may use merge fields.
   * eventIdFrom "trigger": the form submission's event id or the order id (so it matches the browser
   * Pixel's event), else the workflow id; "workflow": always `wf:<workflow>:<step>:<contact>:<run>`.
   */
  z
    .object({
      id,
      type: z.literal("meta_event"),
      datasetId: z.string().trim().max(64).default(""),
      event: z.string().trim().max(40).default("Lead"),
      actionSource: z.enum(["auto", ...(Object.keys(META_ACTION_SOURCES) as [MetaActionSource, ...MetaActionSource[]])]).default("auto"),
      value: z.string().trim().max(200).default(""),
      currency: z.string().trim().max(3).default("INR"),
      customData: z.array(z.object({ key: z.string().trim().max(40), value: z.string().max(500) })).max(20).default([]),
      eventIdFrom: z.enum(["trigger", "workflow"]).default("trigger"),
      identity: z.enum(["auto", "custom"]).default("auto"),
      mapping: z.partialRecord(z.enum(Object.keys(META_IDENTITY_KEYS) as [MetaIdentityKey, ...MetaIdentityKey[]]), z.string().max(500)).default({}),
    })
    .superRefine((s, ctx) => {
      if (!isValidMetaEventName(s.event)) ctx.addIssue({ code: "custom", path: ["event"], message: "Pick a standard event or type a name with letters, digits and _ (up to 40, starting with a letter)" });
      if (!/^[A-Za-z]{3}$/.test(s.currency)) ctx.addIssue({ code: "custom", path: ["currency"], message: "Use a 3-letter currency like INR" });
      if (s.event === "Purchase" && !s.value) ctx.addIssue({ code: "custom", path: ["value"], message: "A Purchase needs a value" });
      for (const row of s.customData) {
        if (!CUSTOM_EVENT_NAME.test(row.key)) ctx.addIssue({ code: "custom", path: ["customData"], message: `“${row.key.slice(0, 40)}” isn't a valid key (letters, digits and _)` });
        else if (["value", "currency", "order_id"].includes(row.key)) ctx.addIssue({ code: "custom", path: ["customData"], message: `Use the Value and Currency fields instead of “${row.key}”` });
      }
    }),
  /**
   * Facebook / Instagram (docs/SOCIAL.md). social_reply_comment: a public reply under the comment that started the
   * run. social_private_reply: a DM to the commenter answering that comment (Meta allows one per comment, within 7
   * days). social_send_dm: a DM, only within 24 hours of the contact's last message (no cold DMs). Skipped (not
   * failed) when Meta's rules don't allow it. Merge fields work.
   */
  z.object({ id, type: z.literal("social_reply_comment"), body: z.string().trim().min(1, "Write the reply").max(2200) }),
  z.object({ id, type: z.literal("social_private_reply"), body: z.string().trim().min(1, "Write the message").max(1000) }),
  z.object({ id, type: z.literal("social_send_dm"), body: z.string().trim().min(1, "Write the message").max(1000) }),
] as const;

/** Steps that can go inside an If / else branch (everything except another If / else). */
export const simpleStepSchema = z.discriminatedUnion("type", simpleSteps);
export type SimpleStep = z.infer<typeof simpleStepSchema>;

const branchCondition = {
  condition: z.enum(Object.keys(BRANCH_CONDITIONS) as [BranchCondition, ...BranchCondition[]]),
  tag: z.string().trim().max(50).default(""),
  field: z.string().trim().max(60).default(""),
  value: z.string().trim().max(200).default(""),
};
/** An "Else if" of an If / else: checked, in order, when the main condition (and earlier branches) didn't match. */
const elseIfBranch = z.object({ id, ...branchCondition, steps: z.array(simpleStepSchema).max(25).default([]) });
export type ElseIfBranch = z.infer<typeof elseIfBranch>;
/** Most "Else if" branches on one If / else. */
export const MAX_ELSE_IF = 8;

const ifElseStep = z.object({
  id,
  type: z.literal("if_else"),
  ...branchCondition,
  yes: z.array(simpleStepSchema).max(25).default([]),
  /** "Else if" branches between Yes and No (the first that matches runs; No runs when none does). */
  branches: z.array(elseIfBranch).max(MAX_ELSE_IF).optional(),
  no: z.array(simpleStepSchema).max(25).default([]),
});

export const stepSchema = z.discriminatedUnion("type", [...simpleSteps, ifElseStep]);
export type WorkflowStep = z.infer<typeof stepSchema>;
export type IfElseStep = z.infer<typeof ifElseStep>;

/** Every step, including those inside If / else branches (for validation and lookups). */
/** A workflow's "Send email" steps in order, labelled "Email 2: <subject>" (the number is what MCP's email_number means). */
export function emailSteps(steps: unknown[]): { stepId: string; label: string }[] {
  type Raw = { type?: unknown; id?: unknown; subject?: unknown; yes?: unknown; no?: unknown; branches?: unknown };
  const list = (v: unknown) => (Array.isArray(v) ? (v as Raw[]).filter((s) => s && typeof s === "object") : []);
  // allSteps' order: each If / else's "yes" steps, its "else if" steps, then its "no" steps.
  const branchSteps = (v: unknown) => (Array.isArray(v) ? (v as { steps?: unknown }[]).flatMap((b) => list(b?.steps)) : []);
  const flat = list(steps).flatMap((s) => (s.type === "if_else" ? [s, ...list(s.yes), ...branchSteps(s.branches), ...list(s.no)] : [s]));
  return flat
    .filter((s) => s.type === "send_email" && typeof s.id === "string")
    .map((s, i) => ({ stepId: s.id as string, label: `Email ${i + 1}: ${String(s.subject ?? "").slice(0, 80) || "(no subject)"}` }));
}

export function allSteps(steps: WorkflowStep[]): WorkflowStep[] {
  return steps.flatMap((s) => (s.type === "if_else" ? [s, ...s.yes, ...(s.branches ?? []).flatMap((b) => b.steps), ...s.no] : [s]));
}

/** An "Else if" branch as the If / else test the runner checks (same condition fields, its own id). */
export function elseIfTest(s: IfElseStep, b: ElseIfBranch): IfElseStep {
  return { id: b.id, type: "if_else", condition: b.condition, tag: b.tag, field: b.field, value: b.value, yes: [], branches: [], no: [] };
}

/**
 * The flat program the runner walks (an enrollment's current_step is a position in it):
 * an If / else becomes a test that falls through to its "yes" steps or jumps to the next test, and the end of
 * "yes" jumps past the rest. Each "else if" is another test (with its steps and a jump to the end) between "yes"
 * and "no", so an If / else without them compiles exactly as before.
 */
export type ProgramOp = { op: "run"; step: SimpleStep } | { op: "if"; step: IfElseStep; elseAt: number } | { op: "goto"; to: number };
export function compileWorkflow(steps: WorkflowStep[]): ProgramOp[] {
  const out: ProgramOp[] = [];
  for (const s of steps) {
    if (s.type !== "if_else") {
      out.push({ op: "run", step: s });
      continue;
    }
    const skips: (ProgramOp & { op: "goto" })[] = [];
    let test: ProgramOp & { op: "if" } = { op: "if", step: s, elseAt: -1 };
    out.push(test);
    for (const y of s.yes) out.push({ op: "run", step: y });
    skips.push({ op: "goto", to: -1 });
    out.push(skips[skips.length - 1]!);
    for (const b of s.branches ?? []) {
      test.elseAt = out.length;
      test = { op: "if", step: elseIfTest(s, b), elseAt: -1 };
      out.push(test);
      for (const y of b.steps) out.push({ op: "run", step: y });
      skips.push({ op: "goto", to: -1 });
      out.push(skips[skips.length - 1]!);
    }
    test.elseAt = out.length;
    for (const n of s.no) out.push({ op: "run", step: n });
    for (const skip of skips) skip.to = out.length;
  }
  return out;
}

/** Program position of each step (by id), so the builder can show who is waiting where. */
export function programPositions(steps: WorkflowStep[]): Map<string, number> {
  const map = new Map<string, number>();
  compileWorkflow(steps).forEach((op, i) => {
    if (op.op !== "goto") map.set(op.step.id, i);
  });
  return map;
}

export function newStep(type: StepType, stepId: string): WorkflowStep {
  if (type === "if_else") return { id: stepId, type, condition: "has_tag", tag: "", field: "", value: "", yes: [], branches: [], no: [] };
  if (type === "webhook") return { id: stepId, type, url: "", secret: "" };
  return newSimpleStep(type, stepId);
}

export function newSimpleStep(type: Exclude<StepType, "if_else">, stepId: string): SimpleStep {
  switch (type) {
    case "wait":
      return { id: stepId, type, amount: 1, unit: "days" };
    case "send_email":
      return { id: stepId, type, subject: "Thanks, {{contact.first_name | there}}!", body: "Hi {{contact.first_name | there}},\n\n" };
    case "send_whatsapp":
      return { id: stepId, type, channel: "qr", body: "Hi {{contact.first_name | there}}! ", template: "", language: "en", params: [], header: "", urlButtons: [], qrFrom: "auto" };
    case "send_whatsapp_template":
      return { id: stepId, type, template: "", language: "en", params: ["{{contact.first_name}}"] };
    case "add_tag":
    case "remove_tag":
      return { id: stepId, type, tag: "" };
    case "create_opportunity":
      return { id: stepId, type, pipelineId: "", stageId: "", title: "{{contact.name}}", value: 0 };
    case "wait_event":
      return { id: stepId, type, amount: 1, unit: "days", when: "before", source: "webinar", ref: "", ifPassed: "skip_messages", time: "09:00", timezone: "Asia/Kolkata" };
    case "register_webinar":
      return { id: stepId, type, webinarId: "" };
    case "wait_window":
      return { id: stepId, type, days: ["mon", "tue", "wed", "thu", "fri"], from: "09:00", to: "18:00" };
    case "wait_until":
      return { id: stepId, type, condition: "replied", tag: "", stepId: "", amount: 2, unit: "days" };
    case "drip":
      return { id: stepId, type, batchSize: 50, every: 1, unit: "hours" };
    case "move_opportunity":
      return { id: stepId, type, pipelineId: "", stageId: "", createIfMissing: true, title: "{{contact.name}}", forwardOnly: true, markWon: false };
    case "set_opportunity_status":
      return { id: stepId, type, pipelineId: "", status: "won", lostReason: "" };
    case "remove_opportunity":
      return { id: stepId, type, pipelineId: "", all: false, openOnly: false };
    case "update_opportunity":
      return { id: stepId, type, pipelineId: "", openOnly: true, title: "", value: "", valueMode: "set", owner: "keep", userId: "" };
    case "update_field":
      return { id: stepId, type, field: "", value: "" };
    case "number_math":
      return { id: stepId, type, field: "", op: "add", amount: "1" };
    case "update_appointment":
      return { id: stepId, type, status: "completed", calendarIds: [] };
    case "formatter":
      return { id: stepId, type, action: "title", input: "{{contact.first_name}}", option: "", option2: "", field: "" };
    case "assign_owner":
      return { id: stepId, type, userIds: [], keepExisting: true };
    case "remove_owner":
    case "delete_contact":
      return { id: stepId, type };
    case "edit_conversation":
      return { id: stepId, type, action: "read" };
    case "set_conversation_ai":
      return { id: stepId, type, on: false };
    case "set_dnd":
      return { id: stepId, type, channels: ["email", "whatsapp"], on: true };
    case "add_note":
      return { id: stepId, type, body: "Automation: {{contact.name}} " };
    case "create_task":
      return { id: stepId, type, title: "Call {{contact.first_name | the lead}}", body: "", dueAmount: 1, dueUnit: "days", assignTo: "owner", userId: "" };
    case "manual_action":
      return { id: stepId, type, kind: "call", title: "Call {{contact.first_name | the lead}}", instructions: "", assignTo: "owner", userId: "" };
    case "notify_team":
      return { id: stepId, type, to: "admins", recipients: ["admins"], userIds: [], emails: "", channel: "email", ...NOTIFY_WHATSAPP_DEFAULTS, includeLead: false, subject: "New lead: {{contact.name}}", body: "{{contact.name}} ({{contact.phone}}, {{contact.email}}) just took a step in your funnel." };
    case "grant_course":
      return { id: stepId, type, courseId: "" };
    case "grant_community":
      return { id: stepId, type, communityId: "" };
    case "revoke_course":
      return { id: stepId, type, courseId: "" };
    case "revoke_community":
      return { id: stepId, type, communityId: "" };
    case "request_review":
      return { id: stepId, type, channel: "whatsapp_qr" };
    case "adjust_score":
      return { id: stepId, type, mode: "add", amount: 10 };
    case "stop_if":
      return { id: stepId, type, condition: "booked", tag: "" };
    case "start_workflow":
      return { id: stepId, type, workflowId: "" };
    case "end_workflow":
      return { id: stepId, type, workflowId: "" };
    case "go_to":
      return { id: stepId, type, stepId: "", times: 3 };
    case "goal":
      return { id: stepId, type, goal: "appointment_booked", tag: "", ifNotMet: "continue" };
    case "update_custom_value":
      return { id: stepId, type, key: "", value: "" };
    case "save_object_record":
      return { id: stepId, type, objectId: "", mode: "update", name: "", values: [] };
    case "ai_prompt":
      return { id: stepId, type, prompt: "Write a warm one-line opener for {{contact.first_name | there}}, who is interested in {{contact.source | our services}}. Plain text only.", saveTo: "none", target: "" };
    case "webhook":
      return { id: stepId, type, url: "", secret: "" };
    case "custom_webhook":
      return { id: stepId, type, method: "POST", url: "", headers: [], contentType: "json", body: '{\n  "email": "{{contact.email}}",\n  "name": "{{contact.name}}"\n}', saveTo: [] };
    case "meta_event":
      return { id: stepId, type, datasetId: "", event: "Lead", actionSource: "auto", value: "", currency: "INR", customData: [], eventIdFrom: "trigger", identity: "auto", mapping: {} };
    case "social_reply_comment":
      return { id: stepId, type, body: "Thanks {{contact.first_name | there}}! Check your messages 🙂" };
    case "social_private_reply":
      return { id: stepId, type, body: "Hi {{contact.first_name | there}}, thanks for your comment! " };
    case "social_send_dm":
      return { id: stepId, type, body: "Hi {{contact.first_name | there}}! " };
  }
}

/** The action source a Meta event step sends: its own choice, or the default for the workflow's trigger. */
export function metaActionSource(step: { actionSource: MetaActionSource | "auto" }, triggerType: string): MetaActionSource {
  return step.actionSource === "auto" ? defaultActionSource(triggerType) : step.actionSource;
}

/** What a "Wait until…" step waits for. */
export const WAIT_UNTIL = { replied: "they reply", booked: "they book", paid: "they pay", has_tag: "they have the tag", opened: "they open the email", clicked: "they click a link in the email" } as const;

export function waitMs(step: { amount: number; unit: "minutes" | "hours" | "days" }) {
  return step.amount * { minutes: 60_000, hours: 3_600_000, days: 86_400_000 }[step.unit];
}

/** Contact fields a "Contact changed" trigger can watch besides custom fields. */
export const CHANGE_FIELDS = { first_name: "First name", last_name: "Last name", email: "Email", phone: "Phone", company_name: "Company", source: "Source", owner_user_id: "Owner" } as const;

/** Contact fields an "Update contact field" step can set besides custom fields (email and phone identify the contact). */
export const UPDATABLE_FIELDS = { first_name: "First name", last_name: "Last name", company_name: "Company", source: "Source" } as const;
const OPPORTUNITY_STATUS_WORDS = { open: "open", won: "won", lost: "lost", abandoned: "abandoned" } as const;
const fieldName = (key: string) => (UPDATABLE_FIELDS as Record<string, string>)[key] ?? (key || "a field");

/** The share (1-99 %) of contacts a random split sends down "Yes"; anything else is 50. */
export function randomPercent(value: string): number {
  const n = Number(value);
  return Number.isInteger(n) && n >= 1 && n <= 99 ? n : 50;
}

const DAY_NAMES: Record<Weekday, string> = { mon: "Mon", tue: "Tue", wed: "Wed", thu: "Thu", fri: "Fri", sat: "Sat", sun: "Sun" };
/** "any day", "Mon–Fri", "Sat, Sun"… */
export function windowDays(days: readonly Weekday[]): string {
  const set = WEEKDAYS.filter((d) => days.includes(d));
  if (set.length === 7) return "any day";
  const first = WEEKDAYS.indexOf(set[0]!);
  const run = set.length > 2 && set.every((d, i) => WEEKDAYS.indexOf(d) === first + i);
  return run ? `${DAY_NAMES[set[0]!]}–${DAY_NAMES[set.at(-1)!]}` : set.map((d) => DAY_NAMES[d]).join(", ");
}

export function describeStep(s: WorkflowStep): string {
  switch (s.type) {
    case "wait":
      return `Wait ${s.amount} ${s.amount === 1 ? s.unit.replace(/s$/, "") : s.unit}`;
    case "send_email":
      return `Email: ${s.subject}`;
    case "send_whatsapp":
      if (s.channel === "qr") return `WhatsApp (QR): ${s.body.slice(0, 60)}`;
      return s.template ? `WhatsApp template: ${s.template}` : `WhatsApp: ${s.body.slice(0, 60)}`;
    case "send_whatsapp_template":
      return `WhatsApp template: ${s.template || "(choose)"}`;
    case "add_tag":
      return s.tag ? `Add tag “${s.tag}”` : "Add tag";
    case "remove_tag":
      return s.tag ? `Remove tag “${s.tag}”` : "Remove tag";
    case "create_opportunity":
      return `Create deal “${s.title}”`;
    case "wait_event": {
      const what = s.source === "webinar" ? "the webinar" : s.source === "appointment" ? "the appointment" : s.source === "funnel" ? "the funnel's event" : s.source === "custom_value" ? `{{custom_values.${s.ref || "…"}}}` : s.ref || "the date";
      const day = s.when === "day_of" && s.source === "date" ? fixedWaitDay(s.ref, s.timezone) : null;
      if (day) return `Wait until ${s.time} on ${new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(`${day}T00:00:00Z`))}`;
      if (s.when === "day_of") return `Wait until ${s.time} on the day of ${what}`;
      const span = s.amount ? `${s.amount} ${s.amount === 1 ? s.unit.replace(/s$/, "") : s.unit} ${s.when} ` : "";
      return `Wait until ${span}${s.amount ? "" : "the start of "}${what}`;
    }
    case "wait_window":
      return `Wait for ${windowDays(s.days)} ${s.from}–${s.to}`;
    case "drip":
      return `Drip: ${s.batchSize} ${s.batchSize === 1 ? "contact" : "contacts"} every ${s.every === 1 ? s.unit.replace(/s$/, "") : `${s.every} ${s.unit}`}`;
    case "wait_until":
      return `Wait until ${WAIT_UNTIL[s.condition]}${s.condition === "has_tag" ? ` “${s.tag}”` : ""} (at most ${s.amount} ${s.amount === 1 ? s.unit.slice(0, -1) : s.unit})`;
    case "move_opportunity":
      return `Move deal to a stage${s.forwardOnly ? " (only forward)" : ""}${s.markWon ? " and mark it won" : ""}`;
    case "set_opportunity_status":
      return `Mark deal ${OPPORTUNITY_STATUS_WORDS[s.status]}`;
    case "remove_opportunity":
      return `Remove ${s.all ? "all their" : "their latest"}${s.openOnly ? " open" : ""} deal${s.all ? "s" : ""}`;
    case "update_opportunity": {
      const parts = [
        s.title ? `name “${s.title.slice(0, 30)}”` : "",
        s.value ? (s.valueMode === "add" ? `add ${s.value} to the value` : `value ${s.value}`) : "",
        s.owner === "contact" ? "owner = the contact's owner" : s.owner === "user" ? "new owner" : "",
      ].filter(Boolean);
      return parts.length ? `Update deal: ${parts.join(", ")}` : "Update deal";
    }
    case "update_field":
      return s.value.trim() ? `Set ${fieldName(s.field)} to “${s.value.trim().slice(0, 40)}”` : `Clear ${fieldName(s.field)}`;
    case "number_math":
      return s.op === "add" ? `Add ${s.amount} to ${s.field}` : s.op === "subtract" ? `Take ${s.amount} from ${s.field}` : s.op === "multiply" ? `Multiply ${s.field} by ${s.amount}` : `Divide ${s.field} by ${s.amount}`;
    case "update_appointment":
      return s.status === "cancelled" ? "Cancel their next appointment" : `Mark their appointment ${s.status === "no_show" ? "no-show" : "showed"}`;
    case "formatter": {
      const what =
        s.action === "date_format"
          ? `Date: ${(DATE_FORMATS as Record<string, string>)[s.option] ?? DATE_FORMATS["d MMM yyyy"]}`
          : s.action === "date_add"
            ? `Date: ${Number(s.option) < 0 ? "take away" : "add"} ${Math.abs(Number(s.option)) || "?"} ${s.option2 || "days"}`
            : FORMATTER_ACTIONS[s.action];
      return `Formatter (${what})${s.field ? ` → ${fieldName(s.field)}` : ""}`;
    }
    case "remove_owner":
      return "Remove owner";
    case "delete_contact":
      return "Delete contact";
    case "edit_conversation":
      return `Conversation: ${CONVERSATION_ACTIONS[s.action].toLowerCase()}`;
    case "set_conversation_ai":
      return s.on ? "AI replies: turn on" : "AI replies: turn off";
    case "assign_owner":
      return s.userIds.length > 1 ? `Assign owner (shared between ${s.userIds.length} people)` : "Assign owner";
    case "set_dnd":
      return `Do not disturb ${s.on ? "on" : "off"} for ${s.channels.map((c) => (c === "email" ? "email" : "WhatsApp")).join(" and ")}`;
    case "add_note":
      return `Add note: ${s.body.slice(0, 60)}`;
    case "create_task":
      return `Create task: ${s.title.slice(0, 60)}`;
    case "manual_action":
      return `${MANUAL_ACTION_LABELS[s.kind]}: ${s.title.slice(0, 60)}`;
    case "register_webinar":
      return "Register for the webinar";
    case "notify_team":
      return `Notify team: ${s.subject}`;
    case "grant_course":
      return "Give course access";
    case "grant_community":
      return "Give community access";
    case "revoke_course":
      return "Remove course access";
    case "revoke_community":
      return "Remove community access";
    case "request_review":
      return `Ask for a review (${s.channel === "email" ? "email" : s.channel === "whatsapp_qr" ? "WhatsApp (QR)" : "WhatsApp"})`;
    case "adjust_score":
      return s.mode === "set" ? `Set lead score to ${s.amount}` : `${s.mode === "add" ? "Add" : "Take"} ${s.amount} ${s.mode === "add" ? "to" : "from"} lead score`;
    case "stop_if":
      return `Stop if ${STOP_CONDITIONS[s.condition]}${s.condition.endsWith("tag") ? ` “${s.tag}”` : ""}`;
    case "start_workflow":
      return "Start another automation";
    case "end_workflow":
      return s.workflowId ? "End another automation" : "End all their other automations";
    case "update_custom_value":
      return `Set {{custom_values.${s.key || "…"}}}`;
    case "save_object_record":
      return s.mode === "create" ? "Create custom object record" : "Create or update custom object record";
    case "ai_prompt":
      return s.saveTo === "field" ? `Ask AI → ${fieldName(s.target)}` : s.saveTo === "custom_value" ? `Ask AI → {{custom_values.${s.target || "…"}}}` : "Ask AI";
    case "goal":
      return `Goal: ${GOAL_WORDS[s.goal]}${s.goal === "tag_added" ? ` “${s.tag || "…"}”` : ""}${s.ifNotMet === "wait" ? " (waits for it)" : s.ifNotMet === "end" ? " (else ends)" : ""}`;
    case "go_to":
      return `Go to another step (at most ${s.times} ${s.times === 1 ? "time" : "times"})`;
    case "webhook":
      return s.url ? `Webhook: ${s.url.replace(/^https:\/\//, "").slice(0, 60)}` : "Webhook (add the address)";
    case "custom_webhook":
      return s.url ? `Custom webhook: ${s.method} ${s.url.replace(/^https:\/\//, "").slice(0, 60)}` : "Custom webhook (add the address)";
    case "meta_event":
      return `Meta event: ${s.event || "(choose)"}`;
    case "social_reply_comment":
      return `Reply to the comment: ${s.body.slice(0, 50)}`;
    case "social_private_reply":
      return `Private reply: ${s.body.slice(0, 50)}`;
    case "social_send_dm":
      return `DM: ${s.body.slice(0, 50)}`;
    case "if_else": {
      const what =
        s.condition === "has_tag" || s.condition === "missing_tag"
          ? `${BRANCH_CONDITIONS[s.condition]} “${s.tag}”`
          : s.condition === "field_equals"
            ? `${s.field || "a field"} is “${s.value}”`
            : s.condition === "field_at_least"
              ? `${s.field || "a field"} is at least ${s.value || "0"}`
              : s.condition === "field_not_empty"
                ? `${s.field || "a field"} is filled in`
              : s.condition === "field_contains"
                ? `${s.field || "a field"} contains “${s.value}”`
              : s.condition === "dnd_on"
                ? `Do not disturb is on${s.field === "email" ? " for email" : s.field === "whatsapp" ? " for WhatsApp" : ""}`
              : s.condition === "in_stage"
                ? "they have an open deal in the stage"
              : s.condition === "has_course"
                ? "they have access to the course"
              : s.condition === "has_community"
                ? "they're in the community"
              : s.condition === "deal_status"
                ? `they have a${s.value === "open" ? "n" : ""} ${(OPPORTUNITY_STATUS_WORDS as Record<string, string>)[s.value] ?? "?"} deal${s.field ? " in the pipeline" : ""}`
              : (s.condition === "opened_email" || s.condition === "clicked_email") && s.field
                ? `${s.condition === "opened_email" ? "they opened" : "they clicked a link in"} the chosen email`
                : s.condition === "random"
                  ? `random ${randomPercent(s.value)}% (A/B split)`
                  : BRANCH_CONDITIONS[s.condition];
      return `If ${what}`;
    }
  }
}
