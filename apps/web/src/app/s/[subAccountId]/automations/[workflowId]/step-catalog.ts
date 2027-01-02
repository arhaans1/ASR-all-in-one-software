import type { StepType, TriggerType } from "@asr/core/workflow-schema";
import {
  Bell,
  Bot,
  BookOpen,
  Calculator,
  CalendarCheck,
  CalendarClock,
  CircleDollarSign,
  ClipboardList,
  Clock,
  Code,
  CornerDownRight,
  CreditCard,
  Database,
  Droplets,
  FileText,
  Flag,
  FormInput,
  Gauge,
  GitBranch,
  GraduationCap,
  Handshake,
  Hourglass,
  Inbox,
  Link2,
  ListTodo,
  Mail,
  Megaphone,
  MessageCircle,
  MessageSquareReply,
  MessagesSquare,
  MousePointerClick,
  OctagonX,
  PhoneCall,
  Play,
  Send,
  ShieldOff,
  Sparkles,
  Square,
  Star,
  StickyNote,
  Tag,
  Timer,
  Trophy,
  Trash2,
  Type,
  UserCog,
  UserMinus,
  UserPlus,
  Users,
  Variable,
  Video,
  Webhook,
  type LucideIcon,
} from "lucide-react";

/**
 * The automation builder's "Add an action" and "Choose a trigger" panes: every step and trigger in a category, with an
 * icon and one line on what it does. The names stay the exact STEP_TYPES / TRIGGER_TYPES labels (tests and the docs
 * use them); this file only groups and explains them.
 */

export type CatalogItem<K extends string> = { key: K; icon: LucideIcon; hint?: string };
export type CatalogGroup<K extends string> = { title: string; tone: Tone; items: CatalogItem<K>[] };
export type Tone = "blue" | "green" | "violet" | "amber" | "rose" | "slate" | "teal";

/** Icon tile colours by category (light and dark). */
export const TONE: Record<Tone, string> = {
  blue: "bg-sky-500/10 text-sky-700 dark:text-sky-300",
  green: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
  violet: "bg-violet-500/10 text-violet-700 dark:text-violet-300",
  amber: "bg-amber-500/10 text-amber-700 dark:text-amber-300",
  rose: "bg-rose-500/10 text-rose-700 dark:text-rose-300",
  slate: "bg-slate-500/10 text-slate-700 dark:text-slate-300",
  teal: "bg-teal-500/10 text-teal-700 dark:text-teal-300",
};

export const ACTION_GROUPS: CatalogGroup<StepType>[] = [
  {
    title: "Messages",
    tone: "blue",
    items: [
      { key: "send_email", icon: Mail, hint: "Plain or designed email from your connected address" },
      { key: "send_whatsapp", icon: MessageCircle, hint: "WhatsApp (QR) text, or an approved template on the API" },
      { key: "notify_team", icon: Bell, hint: "Email or WhatsApp to your team about this contact" },
      { key: "manual_action", icon: PhoneCall, hint: "Queue a call or message for a person, then continue" },
      { key: "request_review", icon: Star, hint: "Send a review request" },
      { key: "social_reply_comment", icon: MessageSquareReply, hint: "Public reply under their comment" },
      { key: "social_private_reply", icon: MessagesSquare, hint: "DM the person who commented" },
      { key: "social_send_dm", icon: Send, hint: "Facebook or Instagram direct message" },
    ],
  },
  {
    title: "Contact",
    tone: "green",
    items: [
      { key: "add_tag", icon: Tag },
      { key: "remove_tag", icon: Tag },
      { key: "update_field", icon: UserCog, hint: "Set a standard or custom field" },
      { key: "assign_owner", icon: UserPlus },
      { key: "remove_owner", icon: UserMinus },
      { key: "add_note", icon: StickyNote },
      { key: "create_task", icon: ListTodo },
      { key: "adjust_score", icon: Gauge, hint: "Add or take away lead score points" },
      { key: "set_dnd", icon: ShieldOff, hint: "Stop or allow messages on a channel" },
      { key: "edit_conversation", icon: Inbox },
      { key: "set_conversation_ai", icon: Bot },
      { key: "delete_contact", icon: Trash2, hint: "Deletes the contact for good (last step only)" },
    ],
  },
  {
    title: "Deals and appointments",
    tone: "violet",
    items: [
      { key: "create_opportunity", icon: Handshake },
      { key: "move_opportunity", icon: CornerDownRight },
      { key: "set_opportunity_status", icon: Flag, hint: "Won, lost or abandoned" },
      { key: "update_opportunity", icon: Handshake },
      { key: "remove_opportunity", icon: Trash2 },
      { key: "update_appointment", icon: CalendarCheck },
    ],
  },
  {
    title: "Courses, communities and webinars",
    tone: "teal",
    items: [
      { key: "grant_course", icon: GraduationCap },
      { key: "revoke_course", icon: GraduationCap },
      { key: "grant_community", icon: Users },
      { key: "revoke_community", icon: Users },
      { key: "register_webinar", icon: Video },
    ],
  },
  {
    title: "Timing",
    tone: "amber",
    items: [
      { key: "wait", icon: Clock, hint: "Minutes, hours or days" },
      { key: "wait_event", icon: CalendarClock, hint: "Before or after a webinar or appointment" },
      { key: "wait_window", icon: Timer, hint: "Only continue on set days and hours" },
      { key: "wait_until", icon: Hourglass },
      { key: "drip", icon: Droplets },
    ],
  },
  {
    title: "Logic",
    tone: "rose",
    items: [
      { key: "if_else", icon: GitBranch, hint: "Branch on tags, fields, deals, replies…" },
      { key: "goal", icon: Flag },
      { key: "go_to", icon: CornerDownRight, hint: "Jump to another step" },
      { key: "stop_if", icon: OctagonX, hint: "End the run when a condition is met" },
      { key: "start_workflow", icon: Play },
      { key: "end_workflow", icon: Square },
    ],
  },
  {
    title: "Data and AI",
    tone: "slate",
    items: [
      { key: "number_math", icon: Calculator },
      { key: "formatter", icon: Type },
      { key: "update_custom_value", icon: Variable },
      { key: "save_object_record", icon: Database },
      { key: "ai_prompt", icon: Sparkles, hint: "Write or decide something with your AI key" },
    ],
  },
  {
    title: "Integrations",
    tone: "slate",
    items: [
      { key: "webhook", icon: Webhook, hint: "POST the contact to a URL" },
      { key: "custom_webhook", icon: Code },
      { key: "meta_event", icon: Megaphone, hint: "Conversions API event for your ads" },
    ],
  },
];

export const TRIGGER_GROUPS: CatalogGroup<TriggerType>[] = [
  {
    title: "Forms and pages",
    tone: "blue",
    items: [
      { key: "form_submitted", icon: FormInput },
      { key: "form_started", icon: FormInput },
      { key: "form_ai_approved", icon: FormInput },
      { key: "form_ai_rejected", icon: FormInput },
      { key: "website_form_submitted", icon: FormInput },
      { key: "facebook_lead_form", icon: FormInput },
      { key: "page_visited", icon: MousePointerClick },
      { key: "trigger_link_clicked", icon: Link2 },
      { key: "inbound_webhook", icon: Webhook },
    ],
  },
  {
    title: "Contact",
    tone: "green",
    items: [
      { key: "contact_created", icon: UserPlus },
      { key: "contact_changed", icon: UserCog },
      { key: "tag_added", icon: Tag },
      { key: "tag_removed", icon: Tag },
      { key: "lead_score_reached", icon: Gauge },
      { key: "dnd_changed", icon: ShieldOff },
      { key: "note_added", icon: StickyNote },
      { key: "date_reminder", icon: CalendarClock },
      { key: "object_record", icon: Database },
    ],
  },
  {
    title: "Appointments",
    tone: "violet",
    items: [
      { key: "appointment_booked", icon: CalendarCheck },
      { key: "appointment_rescheduled", icon: CalendarClock },
      { key: "appointment_cancelled", icon: CalendarCheck },
      { key: "appointment_no_show", icon: CalendarCheck },
      { key: "appointment_completed", icon: CalendarCheck },
    ],
  },
  {
    title: "Payments and documents",
    tone: "amber",
    items: [
      { key: "order_paid", icon: CircleDollarSign },
      { key: "checkout_abandoned", icon: CreditCard },
      { key: "order_refunded", icon: CircleDollarSign },
      { key: "subscription_renewed", icon: CreditCard },
      { key: "subscription_payment_failed", icon: CreditCard },
      { key: "subscription_ended", icon: CreditCard },
      { key: "subscription_trial_started", icon: CreditCard },
      { key: "subscription_plan_changed", icon: CreditCard },
      { key: "document_status_changed", icon: FileText },
      { key: "invoice_overdue", icon: FileText },
    ],
  },
  {
    title: "Deals",
    tone: "violet",
    items: [
      { key: "opportunity_stage_changed", icon: CornerDownRight },
      { key: "opportunity_status_changed", icon: Flag },
      { key: "opportunity_stale", icon: Hourglass },
    ],
  },
  {
    title: "Messages and reviews",
    tone: "blue",
    items: [
      { key: "customer_replied", icon: MessageCircle },
      { key: "whatsapp_group_message", icon: MessagesSquare },
      { key: "email_event", icon: Mail },
      { key: "social_comment", icon: MessageSquareReply },
      { key: "social_comment_keyword", icon: MessageSquareReply },
      { key: "social_dm", icon: MessagesSquare },
      { key: "instagram_story", icon: MessagesSquare },
      { key: "review_rated", icon: Star },
      { key: "review_link_clicked", icon: Star },
    ],
  },
  {
    title: "Courses and communities",
    tone: "teal",
    items: [
      { key: "course_access_granted", icon: GraduationCap },
      { key: "course_started", icon: BookOpen },
      { key: "lesson_completed", icon: BookOpen },
      { key: "module_completed", icon: BookOpen },
      { key: "quiz_submitted", icon: ClipboardList },
      { key: "assignment_submitted", icon: ClipboardList },
      { key: "assignment_reviewed", icon: ClipboardList },
      { key: "course_completed", icon: GraduationCap },
      { key: "course_access_removed", icon: GraduationCap },
      { key: "community_access_granted", icon: Users },
      { key: "community_access_removed", icon: Users },
      { key: "portal_login", icon: UserCog },
      { key: "lesson_watched", icon: Timer },
      { key: "member_inactive", icon: Hourglass },
      { key: "level_reached", icon: Trophy },
    ],
  },
  {
    title: "Webinars",
    tone: "rose",
    items: [
      { key: "webinar_registered", icon: Video },
      { key: "webinar_attended", icon: Video },
      { key: "webinar_missed", icon: Video },
      { key: "webinar_watch_minutes", icon: Timer },
      { key: "webinar_reached_pitch", icon: Video },
      { key: "webinar_left_before_pitch", icon: Video },
      { key: "webinar_offer_clicked", icon: MousePointerClick },
    ],
  },
  {
    title: "Tasks and schedule",
    tone: "slate",
    items: [
      { key: "task_added", icon: ListTodo },
      { key: "task_due", icon: ListTodo },
      { key: "task_completed", icon: ListTodo },
      { key: "schedule", icon: Clock, hint: "Every day, week or month at a set time" },
    ],
  },
];

const actionIndex = new Map(ACTION_GROUPS.flatMap((g) => g.items.map((i) => [i.key, { ...i, tone: g.tone, group: g.title }] as const)));
const triggerIndex = new Map(TRIGGER_GROUPS.flatMap((g) => g.items.map((i) => [i.key, { ...i, tone: g.tone, group: g.title }] as const)));

/** The icon, colour and category of a step (falls back for types added later). */
export function actionMeta(k: StepType) {
  return actionIndex.get(k) ?? { key: k, icon: Sparkles, tone: "slate" as Tone, group: "Other", hint: undefined };
}

export function triggerMeta(k: TriggerType) {
  return triggerIndex.get(k) ?? { key: k, icon: Sparkles, tone: "slate" as Tone, group: "Other", hint: undefined };
}
