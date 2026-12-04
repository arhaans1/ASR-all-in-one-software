import { customValues, studioItems, workflows, type UserTx } from "@asr/db";
import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import type { EmailDesign } from "../email-design";
import { isPermissionDenied, UserFacingError } from "../errors";
import { withTriggerRefs, type ExitGoal, type WorkflowStep, type WorkflowTrigger } from "../workflow-schema";
import { workflowInput } from "../automations";
import { NURTURE_LINK_TAGS, nurtureSchema, type NurtureSequences } from "./nurture";

/**
 * One click from a nurture document (docs/AI-GENERATORS.md "Nurture sequences") to DRAFT automations
 * (never turned on): recovery emails, buyer emails, the assessment unlock sequence and the call-booking
 * sequence, with their triggers, waits and exit goals filled in. The WhatsApp group posts stay in the
 * document (they're posted to a group by hand). Missing link custom values are created empty.
 */

export const NURTURE_FLOWS = ["recovery", "buyer", "unlock", "call_booking"] as const;
export type NurtureFlow = (typeof NURTURE_FLOWS)[number];
export const NURTURE_FLOW_LABELS: Record<NurtureFlow, string> = {
  recovery: "Recovery emails",
  buyer: "Buyer emails",
  unlock: "Assessment unlock",
  call_booking: "Call booking",
};

const optId = z
  .string()
  .trim()
  .max(64)
  .transform((v) => v || null)
  .nullish();

export const nurtureAutomationsInput = z.object({
  flows: z.array(z.enum(NURTURE_FLOWS)).min(1, "Pick at least one sequence").default([...NURTURE_FLOWS]),
  /** Recovery: the opt-in form(s); none = any form. */
  formIds: z.array(z.string().trim().min(1).max(64)).max(20).default([]),
  /** Buyer emails: the course product; none = any payment. */
  productId: optId,
  /** Unlock: the course and the module that unlocks the assessment call. */
  courseId: optId,
  unlockModule: z.coerce.number().int().min(1).max(30).default(3),
  /** Call booking: the assessment-call calendar; none = any calendar. */
  calendarId: optId,
  /** Unlock and call-booking WhatsApp messages: the linked WhatsApp (QR) or the Cloud API (free text, 24-hour window). */
  whatsapp: z.enum(["qr", "api", "off"]).default("qr"),
});
export type NurtureAutomationsOptions = z.input<typeof nurtureAutomationsInput>;

/** Recovery: first email about two hours after the event, then every 3 days. */
export const RECOVERY_DAYS = (n: number) => Array.from({ length: n }, (_, i) => i * 3);
/** Buyer emails: Days 1-5 daily, 7-15 every two days, then every three days (18 … 45, and on). */
export function buyerDays(n: number): number[] {
  const base = [1, 2, 3, 4, 5, 7, 9, 11, 13, 15, 18, 21, 24, 27, 30, 33, 36, 39, 42, 45];
  const out = base.slice(0, n);
  while (out.length < n) out.push(out[out.length - 1]! + 3);
  return out;
}

const BOOKING_BACK: [RegExp, string][] = [
  [/\{\{\s*date_time\s*\}\}/g, "{{appointment.start_time}}"],
  [/\{\{\s*meeting_link\s*\}\}/g, "{{appointment.meeting_location}}"],
  [/\{\{\s*first_name\s*\}\}/g, "{{contact.first_name}}"],
];
/** The call-booking copy is stored with booking-message fields; automations use {{appointment.*}}. */
export const fromBookingFields = (t: string) => BOOKING_BACK.reduce((acc, [re, to]) => acc.replace(re, to), t);
/** "Hi {{contact.first_name}}," reads "Hi there," when the contact has no first name. */
const greet = (t: string) => t.replace(/\b(Hi|Hello|Hey|Dear)(\s+)\{\{\s*contact\.first_name\s*\}\}/g, "$1$2{{contact.first_name | there}}");

type Email = { subject: string; preheader?: string; body: string };
let seq = 0;
const sid = (prefix: string) => `${prefix}${++seq}`;

/** A designed email (the preview line needs a design): one text block per paragraph. */
export function emailStep(e: Email, id: string): WorkflowStep {
  const body = greet(e.body).trim().slice(0, 10_000) || "(write the email)";
  const paras = body.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  const chunks = paras.length > 59 ? [...paras.slice(0, 58), paras.slice(58).join("\n\n")] : paras;
  const design: EmailDesign = {
    version: 1,
    brandColor: "#4f46e5",
    background: "#f4f4f7",
    preheader: (e.preheader ?? "").trim().slice(0, 200),
    blocks: chunks.map((text, i) => ({ id: `${id}_t${i + 1}`, type: "text" as const, text: text.slice(0, 5000), align: "left" as const })),
  };
  return { id, type: "send_email", subject: greet(e.subject).trim().slice(0, 200) || "(subject)", body, design };
}

function whatsappStep(text: string, id: string, channel: "qr" | "api"): WorkflowStep {
  return { id, type: "send_whatsapp", channel, body: greet(text).trim().slice(0, 4096) || "(write the message)", template: "", language: "en", params: [], header: "", urlButtons: [], qrFrom: "auto" };
}

const wait = (amount: number, unit: "minutes" | "hours" | "days", id: string): WorkflowStep => ({ id, type: "wait", amount, unit });
const beforeAppointment = (amount: number, unit: "minutes" | "hours", ref: string, id: string): WorkflowStep => ({
  id,
  type: "wait_event",
  amount,
  unit,
  when: "before",
  source: "appointment",
  ref,
  ifPassed: "skip_messages",
  time: "09:00",
  timezone: "Asia/Kolkata",
});

/** Emails on given days from the trigger (day 0 = `firstWait` after it). */
function onDays(emails: Email[], days: number[], prefix: string, firstWait: WorkflowStep | null): WorkflowStep[] {
  const steps: WorkflowStep[] = [];
  let at = 0;
  emails.forEach((e, i) => {
    const day = days[i]!;
    if (i === 0 && firstWait) steps.push(firstWait);
    if (day > at) steps.push(wait(day - at, "days", sid(`${prefix}w`)));
    at = day;
    steps.push(emailStep(e, sid(`${prefix}e`)));
  });
  return steps;
}

export type WorkflowDraft = { flow: NurtureFlow; name: string; trigger: WorkflowTrigger; steps: WorkflowStep[]; exitOn: ExitGoal[] };

/** The draft workflows for a nurture document (pure; exported for tests). */
export function nurtureWorkflows(n: Omit<NurtureSequences, "community">, raw: NurtureAutomationsOptions, title = "Nurture"): WorkflowDraft[] {
  const o = nurtureAutomationsInput.parse(raw);
  seq = 0;
  const wa = o.whatsapp === "off" ? null : o.whatsapp;
  const name = (flow: NurtureFlow) => `${title.slice(0, 80)}: ${NURTURE_FLOW_LABELS[flow]}`.slice(0, 120);
  const out: WorkflowDraft[] = [];
  for (const flow of NURTURE_FLOWS) {
    if (!o.flows.includes(flow)) continue;
    if (flow === "recovery" && n.recovery.length) {
      const recovery = n.recovery.slice(0, 20);
      out.push({
        flow,
        name: name(flow),
        trigger: withTriggerRefs({ type: "form_submitted", formId: null }, o.formIds),
        steps: onDays(recovery, RECOVERY_DAYS(recovery.length), "r", wait(2, "hours", sid("rw"))),
        exitOn: [{ type: "order_paid" }],
      });
    }
    if (flow === "buyer" && n.buyer.length) {
      const buyer = n.buyer.slice(0, 24);
      out.push({ flow, name: name(flow), trigger: withTriggerRefs({ type: "order_paid", productId: null }, o.productId ? [o.productId] : []), steps: onDays(buyer, buyerDays(buyer.length), "b", null), exitOn: [] });
    }
    if (flow === "unlock" && n.unlock.emails.length) {
      const [u1, ...rest] = n.unlock.emails;
      const steps: WorkflowStep[] = [emailStep(u1!, sid("ue"))];
      if (wa && n.unlock.whatsapp.text) steps.push(whatsappStep(n.unlock.whatsapp.text, sid("uw"), wa));
      for (const e of rest) steps.push(wait(1, "days", sid("ud")), emailStep(e, sid("ue")));
      out.push({ flow, name: name(flow), trigger: { type: "module_completed", courseId: o.courseId ?? null, moduleNumber: o.unlockModule }, steps, exitOn: [{ type: "appointment_booked" }] });
    }
    if (flow === "call_booking" && n.callBooking.length) {
      const ref = o.calendarId ?? "";
      const waits = [null, beforeAppointment(24, "hours", ref, "cw24"), beforeAppointment(1, "hours", ref, "cw1"), beforeAppointment(5, "minutes", ref, "cw5")];
      const steps: WorkflowStep[] = [];
      n.callBooking.slice(0, 4).forEach((c, i) => {
        if (waits[i]) steps.push(waits[i]!);
        const em = c.email;
        steps.push(emailStep({ subject: fromBookingFields(em.subject), preheader: fromBookingFields(em.preheader ?? ""), body: fromBookingFields(em.body) }, sid("ce")));
        if (wa && c.whatsapp) steps.push(whatsappStep(fromBookingFields(c.whatsapp), sid("cw"), wa));
      });
      out.push({ flow, name: name(flow), trigger: withTriggerRefs({ type: "appointment_booked", calendarId: null }, ref ? [ref] : []), steps, exitOn: [] });
    }
  }
  return out;
}

const LINK_NAMES: Record<string, string> = {
  landing_page: "Landing page",
  community_link: "Community link",
  whatsapp_link: "WhatsApp link",
  weekly_call: "Weekly call",
  assessment_booking_link: "Assessment booking link",
};

/**
 * Creates the draft workflows (and any missing link custom values, empty) from a nurture document.
 * Runs as the signed-in person: creating automations and custom values needs an admin (RLS).
 */
export async function createNurtureAutomations(
  tx: UserTx,
  scope: { agencyId: string; subAccountId: string; userId: string },
  itemId: string,
  raw: NurtureAutomationsOptions,
): Promise<{ workflows: { id: string; name: string; flow: NurtureFlow }[]; createdValues: string[] }> {
  const [item] = await tx
    .select({ title: studioItems.title, type: studioItems.itemType, data: studioItems.data })
    .from(studioItems)
    .where(and(eq(studioItems.subAccountId, scope.subAccountId), eq(studioItems.id, itemId)));
  if (!item) throw new UserFacingError("Document not found.");
  if (item.type !== "nurture_sequence") throw new UserFacingError("This isn't a nurture sequences document.");
  const parsed = nurtureSchema.omit({ community: true }).safeParse(item.data); // group posts aren't needed here
  if (!parsed.success) throw new UserFacingError("This document has no sequences to turn into automations. Generate it again.");
  const drafts = nurtureWorkflows(parsed.data, raw, item.title.replace(/^Nurture sequences:?\s*/i, "").trim() || "Nurture");
  if (!drafts.length) throw new UserFacingError("There's nothing to create for the sequences you picked.");
  try {
    const created: { id: string; name: string; flow: NurtureFlow }[] = [];
    for (const d of drafts) {
      const v = workflowInput.parse({ name: d.name, trigger: d.trigger, steps: d.steps, exitOn: d.exitOn });
      const [row] = await tx
        .insert(workflows)
        .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, name: v.name, status: "draft", trigger: v.trigger, steps: v.steps, exitOn: v.exitOn, createdBy: scope.userId })
        .returning({ id: workflows.id });
      created.push({ id: row!.id, name: v.name, flow: d.flow });
    }
    const keys = NURTURE_LINK_TAGS.map((l) => l.tag.replace(/^\{\{custom_values\.|\}\}$/g, ""));
    const have = new Set((await tx.select({ key: customValues.key }).from(customValues).where(and(eq(customValues.subAccountId, scope.subAccountId), inArray(customValues.key, keys)))).map((r) => r.key));
    const createdValues: string[] = [];
    for (const key of keys) {
      if (have.has(key)) continue;
      await tx.insert(customValues).values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, key, name: LINK_NAMES[key] ?? key, value: "", folder: "Nurture" }).onConflictDoNothing();
      createdValues.push(key);
    }
    return { workflows: created, createdValues };
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("Only admins with Automations can create automations.");
    throw error;
  }
}
