import { workflows, type UserTx } from "@asr/db";
import { and, asc, eq } from "drizzle-orm";
import { z } from "zod";
import { createWorkflow, deleteWorkflow, getWorkflow, saveWorkflow, setWorkflowStatus } from "./automations";
import { UserFacingError } from "./errors";
import { SCORE_EVENTS, type ScoreEvent, type ScoreRule } from "./lead-scoring-events";
import type { WorkflowStep, WorkflowTrigger } from "./workflow-schema";

/**
 * Lead scoring rules (docs/CONTACTS.md "Scoring rules", GHL's Scoring): "when a contact <does X>, add / take away N
 * points". Each rule is an ordinary automation in the "Lead scoring" folder (the event as its trigger, one "Change lead
 * score" step), so it runs, logs and can be paused like any other; this module is the simple editor over them.
 */
export const SCORE_RULE_FOLDER = "Lead scoring";

export { SCORE_EVENTS, type ScoreEvent, type ScoreRef, type ScoreRule } from "./lead-scoring-events";
export const scoreRuleInput = z.object({
  event: z.enum(Object.keys(SCORE_EVENTS) as [ScoreEvent, ...ScoreEvent[]]),
  /** The form, calendar, product, page… id, or the tag; "" = any. */
  ref: z.string().trim().max(60).default(""),
  /** What the ref is called, for the automation's name. */
  refLabel: z.string().trim().max(80).default(""),
  points: z.coerce
    .number()
    .int("Use whole points")
    .min(-1000, "Use between -1,000 and 1,000 points")
    .max(1000, "Use between -1,000 and 1,000 points")
    .refine((n) => n !== 0, "Use a number of points other than 0"),
});
export type ScoreRuleInput = z.input<typeof scoreRuleInput>;

const UUID = /^[0-9a-f-]{36}$/i;

/** The automation trigger for a rule's event. */
export function scoreRuleTrigger(event: ScoreEvent, ref: string): WorkflowTrigger {
  const id = ref && UUID.test(ref) ? ref : null;
  switch (event) {
    case "form_submitted":
      return { type: "form_submitted", formId: id, formIds: [] };
    case "appointment_booked":
      return { type: "appointment_booked", calendarId: id, calendarIds: [] };
    case "appointment_no_show":
      return { type: "appointment_no_show", calendarId: id, calendarIds: [] };
    case "order_paid":
      return { type: "order_paid", productId: id, productIds: [] };
    case "email_opened":
      return { type: "email_event", event: "opened", source: "any", broadcastId: null };
    case "email_clicked":
      return { type: "email_event", event: "clicked", source: "any", broadcastId: null };
    case "email_unsubscribed":
      return { type: "email_event", event: "unsubscribed", source: "any", broadcastId: null };
    case "email_bounced":
      return { type: "email_event", event: "bounced", source: "any", broadcastId: null };
    case "customer_replied":
      return { type: "customer_replied", channel: null, keywords: [], match: "contains" };
    case "tag_added":
      return { type: "tag_added", tag: ref };
    case "page_visited":
      return { type: "page_visited", pageId: id };
    case "trigger_link_clicked":
      return { type: "trigger_link_clicked", linkId: id };
    case "webinar_attended":
      return { type: "webinar_attended", webinarId: id, webinarIds: [] };
    case "course_completed":
      return { type: "course_completed", courseId: id };
  }
}

/** Reads a rule back from its automation; null when it was changed in the builder into something else. */
export function scoreRuleFrom(w: { id: string; name: string; status: string; trigger: WorkflowTrigger; steps: WorkflowStep[] }): ScoreRule | null {
  const [step, ...rest] = w.steps;
  if (!step || rest.length || step.type !== "adjust_score" || step.mode === "set" || !step.amount) return null;
  const t = w.trigger as WorkflowTrigger & Record<string, unknown>;
  const one = (single: unknown, many: unknown) => (Array.isArray(many) && many.length ? (many.length === 1 ? String(many[0]) : null) : typeof single === "string" ? single : "");
  let event: ScoreEvent;
  let ref: string | null = "";
  switch (t.type) {
    case "email_event": {
      if (t.source && t.source !== "any") return null;
      const map = { opened: "email_opened", clicked: "email_clicked", unsubscribed: "email_unsubscribed", bounced: "email_bounced" } as const;
      const e = map[t.event as keyof typeof map];
      if (!e || t.broadcastId) return null;
      event = e;
      break;
    }
    case "customer_replied":
      if ((t.keywords as unknown[] | undefined)?.length || t.channel) return null;
      event = "customer_replied";
      break;
    case "form_submitted":
      [event, ref] = ["form_submitted", one(t.formId, t.formIds)];
      break;
    case "appointment_booked":
    case "appointment_no_show":
      [event, ref] = [t.type, one(t.calendarId, t.calendarIds)];
      break;
    case "order_paid":
      [event, ref] = ["order_paid", one(t.productId, t.productIds)];
      break;
    case "webinar_attended":
      [event, ref] = ["webinar_attended", one(t.webinarId, t.webinarIds)];
      break;
    case "tag_added":
      [event, ref] = ["tag_added", String(t.tag ?? "")];
      break;
    case "page_visited":
      [event, ref] = ["page_visited", one(t.pageId, null)];
      break;
    case "trigger_link_clicked":
      [event, ref] = ["trigger_link_clicked", one(t.linkId, null)];
      break;
    case "course_completed":
      [event, ref] = ["course_completed", one(t.courseId, null)];
      break;
    default:
      return null;
  }
  if (ref === null) return null;
  return { id: w.id, name: w.name, status: w.status, event, ref, points: step.mode === "subtract" ? -step.amount : step.amount };
}

/** The rule's automation name, e.g. "Submits a form: Free audit (+10)". */
export function scoreRuleName(event: ScoreEvent, refLabel: string, points: number): string {
  const label = refLabel ? `${SCORE_EVENTS[event].label}: ${refLabel.slice(0, 60)}` : SCORE_EVENTS[event].label;
  return `${label} (${points > 0 ? "+" : ""}${points})`;
}

/** The account's scoring rules (automations in the "Lead scoring" folder that are still a rule), oldest first. */
export async function listScoreRules(tx: UserTx, subAccountId: string): Promise<{ rules: ScoreRule[]; other: { id: string; name: string }[] }> {
  const rows = await tx
    .select({ id: workflows.id })
    .from(workflows)
    .where(and(eq(workflows.subAccountId, subAccountId), eq(workflows.folder, SCORE_RULE_FOLDER)))
    .orderBy(asc(workflows.createdAt));
  const rules: ScoreRule[] = [];
  const other: { id: string; name: string }[] = [];
  for (const r of rows) {
    const w = await getWorkflow(tx, subAccountId, r.id);
    if (!w) continue;
    const rule = scoreRuleFrom(w);
    if (rule) rules.push(rule);
    else other.push({ id: w.id, name: w.name });
  }
  return { rules, other };
}

/** Adds a rule (ruleId null) or changes one; it's turned on straight away. Returns the automation's id. */
export async function saveScoreRule(tx: UserTx, scope: { agencyId: string; subAccountId: string; userId: string }, ruleId: string | null, raw: ScoreRuleInput): Promise<string> {
  const parsed = scoreRuleInput.safeParse(raw);
  if (!parsed.success) throw new UserFacingError(parsed.error.issues[0]!.message);
  const v = parsed.data;
  const ref = SCORE_EVENTS[v.event].ref;
  if (ref === "tag" && !v.ref) throw new UserFacingError("Choose the tag");
  if (ref && ref !== "tag" && v.ref && !UUID.test(v.ref)) throw new UserFacingError("Choose one from the list");
  const name = scoreRuleName(v.event, ref ? v.refLabel || (ref === "tag" ? v.ref : "") : "", v.points);
  let id = ruleId;
  if (id) {
    const w = await getWorkflow(tx, scope.subAccountId, id);
    if (!w) throw new UserFacingError("That rule no longer exists.");
  } else {
    id = await createWorkflow(tx, scope, name, SCORE_RULE_FOLDER);
  }
  const step: WorkflowStep = { id: "score", type: "adjust_score", mode: v.points > 0 ? "add" : "subtract", amount: Math.abs(v.points) };
  await saveWorkflow(tx, scope.subAccountId, id, { name, trigger: scoreRuleTrigger(v.event, v.ref), steps: [step] });
  await setWorkflowStatus(tx, scope.subAccountId, id, "active");
  return id;
}

/** Turns a rule on or off. */
export async function setScoreRuleOn(tx: UserTx, subAccountId: string, ruleId: string, on: boolean) {
  await setWorkflowStatus(tx, subAccountId, ruleId, on ? "active" : "paused");
}

export async function deleteScoreRule(tx: UserTx, subAccountId: string, ruleId: string) {
  await deleteWorkflow(tx, subAccountId, ruleId);
}
