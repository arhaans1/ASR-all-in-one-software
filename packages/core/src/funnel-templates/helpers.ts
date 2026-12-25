import { PLACEHOLDER, type FunnelSettings } from "../funnel-settings";
import { appOrigin } from "../trigger-links";
import { NOTIFY_WHATSAPP_DEFAULTS, type ExitGoal, type WorkflowStep } from "../workflow-schema";
import type { TemplateContext, TemplateWorkflow } from "./types";

/** Building blocks shared by the funnel templates. */

export const hi = "Hi {{contact.first_name | there}},";
export const STOP_BOOKED_PAID: ExitGoal[] = [{ type: "appointment_booked" }, { type: "order_paid" }];
export const STOP_PAID: ExitGoal[] = [{ type: "order_paid" }];

/** Steps for the chosen WhatsApp channel: QR sends free text; the official API needs an approved template; "none" sends nothing. */
export function whatsapp(s: FunnelSettings, id: string, text: string, template?: { name: string; params: string[] }): WorkflowStep[] {
  if (s.whatsappChannel === "none") return [];
  if (s.whatsappChannel === "qr") return [{ id, type: "send_whatsapp", channel: "qr", body: `${PLACEHOLDER} ${text}`, template: "", language: "en", params: [], header: "", urlButtons: [], qrFrom: "auto" }];
  if (!template) return []; // Free text over the official API only works within 24 h of their last message.
  return [{ id, type: "send_whatsapp", channel: "api", body: "", template: template.name, language: "en", params: template.params, header: "", urlButtons: [], qrFrom: "auto" }];
}

/** WhatsApp over QR only (no approved template for it). */
export const whatsappQr = (s: FunnelSettings, id: string, text: string) => (s.whatsappChannel === "qr" ? whatsapp(s, id, text) : []);

export const email = (id: string, subject: string, body: string): WorkflowStep => ({ id, type: "send_email", subject, body: `${PLACEHOLDER} ${body}` });

export const wait = (id: string, amount: number, unit: "minutes" | "hours" | "days"): WorkflowStep => ({ id, type: "wait", amount, unit });

export const tag = (id: string, name: string): WorkflowStep => ({ id, type: "add_tag", tag: name });

/** Waits relative to the event: the contact's own session on the linked webinar, else the funnel's event time. */
type WaitEvent = Extract<WorkflowStep, { type: "wait_event" }>;
export function untilEvent(ctx: TemplateContext, id: string, amount: number, unit: "minutes" | "hours" | "days"): WaitEvent {
  const own = ctx.ids.webinarId;
  return { id, type: "wait_event", amount, unit, when: "before", source: own ? "webinar" : "funnel", ref: own ? ctx.ids.webinarId! : "", ifPassed: "skip_messages", time: "09:00", timezone: ctx.settings.timezone };
}

/** Waits relative to the contact's next booked call (on the funnel's calendar, if one is set). */
export function untilCall(ctx: TemplateContext, id: string, amount: number, unit: "minutes" | "hours" | "days"): WaitEvent {
  return { id, type: "wait_event", amount, unit, when: "before", source: "appointment", ref: ctx.settings.calendarId, ifPassed: "skip_messages", time: "09:00", timezone: ctx.settings.timezone };
}

/**
 * Moves (or creates) the contact's deal in the funnel's pipeline; `create: false` only moves an existing deal. Every
 * template move only goes forward: a deal already in a later stage stays there (someone who fills the form again after
 * buying stays in Paid). `back`: the few moves whose point is to come back from a later stage (booking again after a
 * no-show, attending after being marked no-show). A lost deal always moves (0851). `markWon`: also mark it won.
 */
export function move(ctx: TemplateContext, id: string, stage: string, create = true, opts: { markWon?: boolean; back?: boolean } = {}): WorkflowStep[] {
  const stageId = ctx.ids.stages[stage];
  if (!ctx.ids.pipelineId || !stageId) return [];
  return [{ id, type: "move_opportunity", pipelineId: ctx.ids.pipelineId, stageId, createIfMissing: create, title: "{{contact.name}}: {{funnel.event_title}}", forwardOnly: !opts.back, markWon: !!opts.markWon }];
}

/**
 * A pipeline stage driven by an event: a payment for the funnel's product or a booking on its
 * calendar. Only deals already in this funnel's pipeline move, so "any product / any calendar"
 * never pulls unrelated buyers into it.
 */
export function stageWorkflow(key: string, name: string, on: "order_paid" | "appointment_booked", stage: string): TemplateWorkflow {
  return {
    key,
    name,
    build: (ctx) => ({
      trigger: on === "order_paid" ? { type: "order_paid", productId: ctx.settings.offerProductId || null } : { type: "appointment_booked", calendarId: ctx.settings.calendarId || null },
      steps: move(ctx, `${key}-deal`, stage, false),
    }),
  };
}

export const notify = (id: string, subject: string, body: string): WorkflowStep => ({ id, type: "notify_team", to: "admins", userIds: [], emails: "", channel: "email", ...NOTIFY_WHATSAPP_DEFAULTS, includeLead: false, subject, body });

/**
 * Attendance is tracked on the linked webinar: in our room, and with Zoom or Meet through the tracked
 * join link. Without a linked webinar (older funnels) the team adds the tag by hand.
 */
export function webinarTrigger(ctx: TemplateContext, type: "webinar_attended" | "webinar_missed" | "webinar_offer_clicked", tagName: string) {
  return ctx.ids.webinarId ? ({ type, webinarId: ctx.ids.webinarId } as const) : ({ type: "tag_added", tag: tagName } as const);
}

/** The webinar reminder sequence shared by the free and paid webinars (T = start; each skipped if already past). */
export function webinarReminders(ctx: TemplateContext, p: string): WorkflowStep[] {
  const s = ctx.settings;
  const join = "Your joining link: {{funnel.join_link}}";
  const first = "{{contact.first_name | there}}";
  return [
    untilEvent(ctx, `${p}-wait-1d`, 1, "days"),
    email(`${p}-24h`, "Tomorrow: {{funnel.event_title}}", `${hi}\n\nA reminder that {{funnel.event_title}} is tomorrow, {{funnel.event_start}}.\n\n${join}`),
    ...whatsapp(s, `${p}-24h-wa`, `${hi} {{funnel.event_title}} is tomorrow at {{funnel.event_time}}. See you there!`, { name: "webinar_reminder_24h", params: [first, "{{funnel.event_title}}", "{{funnel.event_time}}"] }),
    { ...untilEvent(ctx, `${p}-wait-morning`, 0, "hours"), when: "day_of", time: "09:00" },
    email(`${p}-morning`, "Today: {{funnel.event_title}}", `${hi}\n\nIt's today! {{funnel.event_title}} starts at {{funnel.event_time}}.\n\n${join}`),
    ...whatsapp(s, `${p}-morning-wa`, `${hi} it's today! {{funnel.event_title}} starts at {{funnel.event_time}}.`, { name: "webinar_reminder_1h", params: [first, "{{funnel.event_title}}", "today at {{funnel.event_time}}", "{{funnel.join_link}}"] }),
    untilEvent(ctx, `${p}-wait-3h`, 3, "hours"),
    ...whatsapp(s, `${p}-3h-wa`, `${hi} {{funnel.event_title}} starts in 3 hours. Keep this link handy: {{funnel.join_link}}`, { name: "webinar_reminder_1h", params: [first, "{{funnel.event_title}}", "in 3 hours", "{{funnel.join_link}}"] }),
    untilEvent(ctx, `${p}-wait-1h`, 1, "hours"),
    email(`${p}-1h`, "Starting in 1 hour: {{funnel.event_title}}", `${hi}\n\nWe start in about an hour.\n\n${join}`),
    ...whatsapp(s, `${p}-1h-wa`, `${hi} we start in 1 hour. Join here: {{funnel.join_link}}`, { name: "webinar_reminder_1h", params: [first, "{{funnel.event_title}}", "in 1 hour", "{{funnel.join_link}}"] }),
    untilEvent(ctx, `${p}-wait-15m`, 15, "minutes"),
    ...whatsapp(s, `${p}-15m-wa`, `${hi} we start in 15 minutes. Join here: {{funnel.join_link}}`, { name: "webinar_reminder_1h", params: [first, "{{funnel.event_title}}", "in 15 minutes", "{{funnel.join_link}}"] }),
    email(`${p}-15m`, "Starting in 15 minutes", `${hi}\n\nWe start in 15 minutes. Grab a notebook and join a few minutes early.\n\n${join}`),
    untilEvent(ctx, `${p}-wait-live`, 0, "minutes"),
    ...whatsapp(s, `${p}-live-wa`, `${hi} we're live now! Join here: {{funnel.join_link}}`, { name: "webinar_live_now", params: [first, "{{funnel.join_link}}"] }),
    email(`${p}-live`, "We're live: {{funnel.event_title}}", `${hi}\n\nWe're starting now!\n\n${join}`),
  ];
}

/** The WhatsApp API templates the webinar reminders use. */
export const WEBINAR_WA_TEMPLATES = [
  { name: "webinar_registered", category: "UTILITY" as const, body: "Hi {{1}}, you're registered for {{2}} on {{3}}. Join the WhatsApp group for updates: {{4}}", example: ["Asha", "Grow your clinic", "Saturday, 14 March, 7:00 pm IST", "https://chat.whatsapp.com/abc"] },
  { name: "webinar_reminder_24h", category: "UTILITY" as const, body: "Hi {{1}}, a reminder that {{2}} is tomorrow at {{3}}. See you there!", example: ["Asha", "Grow your clinic", "7:00 pm IST"] },
  { name: "webinar_reminder_1h", category: "UTILITY" as const, body: "Hi {{1}}, {{2}} starts {{3}}. Join here: {{4}}", example: ["Asha", "Grow your clinic", "in 1 hour", "https://crm.asrmediapro.com/w/room/abc"] },
  { name: "webinar_live_now", category: "UTILITY" as const, body: "Hi {{1}}, we're live now! Join here: {{2}}", example: ["Asha", "https://crm.asrmediapro.com/w/room/abc"] },
  { name: "webinar_replay", category: "MARKETING" as const, body: "Hi {{1}}, here's the replay of the webinar, up for a limited time: {{2}}", example: ["Asha", "https://crm.asrmediapro.com/w/room/abc"] },
];

/** A sequence of emails at the given offsets (in hours from the start), with waits in between. */
export function emailSeries(p: string, hoursAt: number[], subject: (n: number) => string, body: (n: number) => string, extra?: (n: number) => WorkflowStep[]): WorkflowStep[] {
  const out: WorkflowStep[] = [];
  let at = 0;
  hoursAt.forEach((h, i) => {
    const gap = h - at;
    if (gap > 0) out.push(gap % 24 === 0 ? wait(`${p}-w${i + 1}`, gap / 24, "days") : gap >= 1 && Number.isInteger(gap) ? wait(`${p}-w${i + 1}`, gap, "hours") : wait(`${p}-w${i + 1}`, Math.max(1, Math.round(gap * 60)), "minutes"));
    at = h;
    out.push(email(`${p}-e${i + 1}`, subject(i + 1), body(i + 1)));
    if (extra) out.push(...extra(i + 1));
  });
  return out;
}

/** The full address of one of the funnel's own pages (created before the automations are built). */
export function pageUrl(ctx: TemplateContext, step: string, fallback = "[page link]") {
  const path = ctx.ids.pagePaths[step];
  const origin = appOrigin();
  return path && origin ? `${origin}${path}` : fallback;
}
