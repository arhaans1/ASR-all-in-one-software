import type { UserTx } from "@asr/db";
import { ZodError } from "zod";
import { getWorkflow, saveWorkflow, workflowInput, type WorkflowRecord } from "./automations";
import { UserFacingError } from "./errors";
import type { FunnelSettings } from "./funnel-settings";
import type { FunnelTemplate, TemplateIds } from "./funnel-templates/types";
import { allSteps, describeStep, triggerRefKey, triggerRefs, withTriggerRefs, type WorkflowStep, type WorkflowTrigger } from "./workflow-schema";

/**
 * Keeping a funnel's automations in step with its settings without throwing away anyone's edits (docs/FUNNELS.md
 * "Settings and the funnel's automations"). A settings save only changes the places that point at what changed:
 *
 * - a new booking calendar, product or linked webinar: the trigger's calendar / product / webinar, "Wait until …
 *   before the call / webinar" steps, "Register for webinar" and "Update appointment status" steps;
 * - a new WhatsApp channel: the channel on the WhatsApp steps (their text stays).
 *
 * Text, waits, deal names, tags, extra steps and automations someone added stay as they are. An automation that
 * still matches the template exactly is simply built again from it (there's nothing of anyone's to lose). Changes
 * that add or remove steps in an edited automation (WhatsApp turned on or off, the lead-gen delivery email), and
 * WhatsApp text that would go over the official API (free text there only reaches people who wrote in the last 24
 * hours), are only made once the person confirms: `AutomationChangesNeedConfirm` lists them and nothing is saved.
 * What can't be updated safely (a trigger or step changed by hand) is left alone and reported in `notUpdated`.
 * Building every automation again from the template is a separate, deliberate action (`resetFunnelAutomations`).
 */

export type AutomationsReport = {
  /** Automations that changed, with what changed in words. */
  updated: { id: string; name: string; changes: string[] }[];
  /** Automations (or parts of them) left alone because they couldn't be updated safely. */
  notUpdated: { id: string; name: string; reason: string }[];
};

export type PendingAutomationChange = { workflowId: string; workflowName: string; step: string; change: string };

export const CONFIRM_AUTOMATION_CHANGES = "confirm_automation_changes";

/** Thrown (so the save rolls back) when a settings change needs the person's OK first; `changes` lists it all. */
export class AutomationChangesNeedConfirm extends UserFacingError {
  readonly changes: PendingAutomationChange[];
  constructor(changes: PendingAutomationChange[]) {
    const lines = changes.slice(0, 20).map((c) => `• ${c.workflowName}: ${c.step}: ${c.change}`);
    const more = changes.length > 20 ? `\n… and ${changes.length - 20} more` : "";
    super(`These automation steps would change. Nothing was saved yet; confirm to go ahead:\n${lines.join("\n")}${more}`, CONFIRM_AUTOMATION_CHANGES);
    this.name = "AutomationChangesNeedConfirm";
    this.changes = changes;
  }
}

export const emptyAutomationsReport = (): AutomationsReport => ({ updated: [], notUpdated: [] });

type Built = { trigger: WorkflowTrigger; steps: WorkflowStep[]; exitOn: unknown[] };
type Side = { settings: FunnelSettings; ids: TemplateIds };

export type SyncInput = {
  template: FunnelTemplate;
  funnelName: string;
  prev: Side;
  next: Side;
  /** Template workflow key → automation id (`funnels.assets.workflows`). */
  workflows: Record<string, string>;
  /** Forms added to the funnel later whose submissions also start its form automations. */
  withLinkedForms: (t: WorkflowTrigger) => WorkflowTrigger;
  /** The person confirmed the changes `AutomationChangesNeedConfirm` listed. */
  confirmed: boolean;
};

/** A template workflow's output as it's stored (defaults filled in, trigger ids both ways), or null if it doesn't parse. */
function normalize(b: { trigger: WorkflowTrigger; steps: WorkflowStep[]; exitOn?: unknown[] }, linked: (t: WorkflowTrigger) => WorkflowTrigger): Built | null {
  const parsed = workflowInput.safeParse({ name: "x", trigger: linked(b.trigger), steps: b.steps, exitOn: b.exitOn ?? [] });
  if (!parsed.success) return null;
  return { trigger: withTriggerRefs(parsed.data.trigger, triggerRefs(parsed.data.trigger)), steps: parsed.data.steps, exitOn: parsed.data.exitOn };
}

/** JSON with keys sorted (stored rows and freshly built ones can list keys in another order). */
function stable(v: unknown): string {
  return JSON.stringify(v, (_k, x: unknown) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : x));
}
const same = (a: unknown, b: unknown) => stable(a) === stable(b);
const sameSet = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));

/** Calls `fn` on every step, If / else branches included, and returns the steps with its replacements. */
function mapSteps(steps: WorkflowStep[], fn: (s: WorkflowStep) => WorkflowStep | null): WorkflowStep[] {
  const out: WorkflowStep[] = [];
  for (const s of steps) {
    const next = fn(s);
    if (next === null) continue;
    if (next.type === "if_else") {
      out.push({
        ...next,
        yes: mapSteps(next.yes, fn) as typeof next.yes,
        branches: (next.branches ?? []).map((b) => ({ ...b, steps: mapSteps(b.steps, fn) as typeof b.steps })),
        no: mapSteps(next.no, fn) as typeof next.no,
      });
    } else out.push(next);
  }
  return out;
}

/** Fields a settings change may update, by step type; nothing else (text, waits, names…) is ever touched. */
function pointerFields(s: WorkflowStep): string[] {
  if (s.type === "wait_event") return ["source", "ref"];
  if (s.type === "register_webinar") return ["webinarId"];
  if (s.type === "update_appointment") return ["calendarIds"];
  return [];
}

const label = (s: WorkflowStep) => describeStep(s).slice(0, 120);

/** Old → new ids from the settings (only real ids on both sides: "" means "any", which is matched by the template instead). */
function idSwaps(prev: Side, next: Side) {
  const pairs = (a: string | null | undefined, b: string | null | undefined) => (a && b && a !== b ? { from: a, to: b } : null);
  return {
    calendar: pairs(prev.settings.calendarId, next.settings.calendarId),
    product: pairs(prev.settings.offerProductId, next.settings.offerProductId),
    webinar: pairs(prev.ids.webinarId, next.ids.webinarId),
  };
}

type Plan = { id: string; name: string; trigger: WorkflowTrigger; steps: WorkflowStep[]; exitOn: unknown[]; changes: string[]; rebuilt: boolean };

/** Works out the changes for one automation. Returns null when nothing changes. */
function planOne(
  actual: WorkflowRecord,
  oldB: Built | null,
  newB: Built | null,
  input: SyncInput,
  pending: PendingAutomationChange[],
  report: AutomationsReport,
): Plan | null {
  const { prev, next } = input;
  const skip = (reason: string) => report.notUpdated.push({ id: actual.id, name: actual.name, reason });
  const ask = (step: string, change: string) => pending.push({ workflowId: actual.id, workflowName: actual.name, step, change });

  // Still exactly the template's: build it again (nothing of anyone's to lose), keeping its name.
  // (Funnels store their template automations as built, so the trigger's ids are compared the way they're saved.)
  const storedTrigger = withTriggerRefs(actual.trigger, triggerRefs(actual.trigger));
  if (oldB && newB && same(storedTrigger, oldB.trigger) && same(actual.steps, oldB.steps) && same(actual.exitOn, oldB.exitOn)) {
    if (same(oldB, newB)) return null;
    return { id: actual.id, name: actual.name, trigger: newB.trigger, steps: newB.steps, exitOn: newB.exitOn, changes: ["no edits of yours, so it was built again from the template with the new settings"], rebuilt: true };
  }

  const changes = new Set<string>();
  let trigger = actual.trigger;
  let steps = actual.steps;
  const swaps = idSwaps(prev, next);

  // 1. The trigger's calendar / product / webinar.
  const key = triggerRefKey(trigger);
  if (key && key !== "formId") {
    const what = key === "calendarId" ? "booking calendar" : key === "productId" ? "product" : "webinar";
    const tOld = oldB?.trigger;
    const tNew = newB?.trigger;
    const templateMoves = tOld && tNew && tOld.type === tNew.type && !same(triggerRefs(tOld), triggerRefs(tNew));
    const current = triggerRefs(trigger);
    if (templateMoves && trigger.type === tOld!.type) {
      const from = triggerRefs(tOld!);
      const to = triggerRefs(tNew!);
      if (sameSet(current, from)) trigger = withTriggerRefs(trigger, to);
      else if (from.length === 1 && to.length <= 1 && current.includes(from[0]!)) trigger = withTriggerRefs(trigger, current.map((c) => (c === from[0] ? to[0] : c)).filter((c): c is string => !!c));
      else if (!sameSet(current, to)) skip(`Its trigger's ${what} was changed by hand, so it wasn't changed.`);
    } else {
      // Not a template trigger (changed by hand, or an extra automation): only swap the old id where it's picked.
      const swap = key === "calendarId" ? swaps.calendar : key === "productId" ? swaps.product : swaps.webinar;
      if (swap && current.includes(swap.from)) trigger = withTriggerRefs(trigger, current.map((c) => (c === swap.from ? swap.to : c)));
    }
    if (!same(trigger, actual.trigger)) changes.add(`trigger's ${what}`);
  }

  // 2. Steps that point at the calendar / webinar: the template's own (matched by id) and any with the old id.
  const oldById = new Map(oldB ? allSteps(oldB.steps).map((s) => [s.id, s] as const) : []);
  const newById = new Map(newB ? allSteps(newB.steps).map((s) => [s.id, s] as const) : []);
  steps = mapSteps(steps, (s) => {
    const o = oldById.get(s.id);
    const n = newById.get(s.id);
    let out = s;
    const fields = pointerFields(s);
    if (o && n && o.type === s.type && n.type === s.type && fields.some((f) => !same((o as never)[f], (n as never)[f]))) {
      const moved = fields.filter((f) => !same((o as never)[f], (n as never)[f]));
      if (moved.every((f) => same((s as never)[f], (o as never)[f]))) out = { ...s, ...Object.fromEntries(moved.map((f) => [f, (n as never)[f]])) } as WorkflowStep;
      else if (!moved.every((f) => same((s as never)[f], (n as never)[f]))) skip(`The step “${label(s)}” was changed by hand, so it wasn't changed.`);
    } else {
      if (s.type === "wait_event" && s.source === "appointment" && swaps.calendar && s.ref === swaps.calendar.from) out = { ...s, ref: swaps.calendar.to };
      if (s.type === "wait_event" && s.source === "webinar" && swaps.webinar && s.ref === swaps.webinar.from) out = { ...s, ref: swaps.webinar.to };
      if (s.type === "register_webinar" && swaps.webinar && s.webinarId === swaps.webinar.from) out = { ...s, webinarId: swaps.webinar.to };
      if (s.type === "update_appointment" && swaps.calendar && s.calendarIds.includes(swaps.calendar.from)) out = { ...s, calendarIds: s.calendarIds.map((c) => (c === swaps.calendar!.from ? swaps.calendar!.to : c)) };
    }
    if (out !== s) changes.add(`“${label(out)}”`);
    return out;
  });

  // 3. The WhatsApp channel: only the channel on the WhatsApp steps; their text stays.
  const from = prev.settings.whatsappChannel;
  const to = next.settings.whatsappChannel;
  const handled = new Set<string>();
  if (from !== to && from !== "none") {
    steps = mapSteps(steps, (s) => {
      if (s.type !== "send_whatsapp" || s.channel !== from) return s;
      handled.add(s.id);
      if (to === "none") {
        // Like every change asked about, it's only saved once confirmed (otherwise nothing is saved).
        ask(label(s), "removed (WhatsApp is turned off for this funnel)");
        changes.add(`removed “${label(s)}”`);
        return null;
      }
      if (to === "qr" && !s.body.trim()) {
        skip(`“${label(s)}” sends an approved template and has no text for WhatsApp (QR), so it stays on the official API.`);
        return s;
      }
      if (to === "api" && !s.template) ask(label(s), "goes over the official WhatsApp API with the same text; until you pick an approved template, it only reaches people who messaged in the last 24 hours");
      changes.add(`WhatsApp channel on “${label(s)}”`);
      return { ...s, channel: to };
    });
  }

  // 4. Steps the template adds or takes away for the new settings (WhatsApp turned on, the delivery email…), asked
  // first: added after the same step as in the template, removed only if it's still there.
  if (oldB && newB) {
    const oldIds = new Set(allSteps(oldB.steps).map((s) => s.id));
    const newIds = new Set(allSteps(newB.steps).map((s) => s.id));
    for (const id of oldIds) {
      if (newIds.has(id) || handled.has(id)) continue;
      const s = allSteps(steps).find((x) => x.id === id);
      if (!s) continue;
      ask(label(s), "removed (the template no longer has it with these settings)");
      steps = mapSteps(steps, (x) => (x.id === id ? null : x));
      changes.add(`removed “${label(s)}”`);
    }
    const top = new Set(newB.steps.map((s) => s.id));
    for (const s of allSteps(newB.steps)) {
      if (oldIds.has(s.id) || allSteps(steps).some((x) => x.id === s.id)) continue;
      if (!top.has(s.id)) {
        skip(`“${label(s)}” goes inside an If / else in the template; add it yourself (or reset the automations to the template).`);
        continue;
      }
      const i = newB.steps.findIndex((x) => x.id === s.id);
      const after = i === 0 ? null : newB.steps[i - 1]!.id;
      const at = after === null ? 0 : steps.findIndex((x) => x.id === after) + 1;
      if (at === 0 && after !== null) {
        skip(`Couldn't find where to add “${label(s)}” (the step before it was removed or moved), so it wasn't added.`);
        continue;
      }
      ask(label(s), "added (from the template, for these settings)");
      steps = [...steps.slice(0, at), s, ...steps.slice(at)];
      changes.add(`added “${label(s)}”`);
    }
  }

  if (!changes.size) return null;
  return { id: actual.id, name: actual.name, trigger, steps, exitOn: actual.exitOn, changes: [...changes], rebuilt: false };
}

/**
 * Brings a funnel's own automations in line with changed settings, keeping everyone's edits (see the top of this
 * file). Throws `AutomationChangesNeedConfirm` (before saving anything) when a change needs the person's OK.
 */
export async function syncFunnelAutomations(tx: UserTx, subAccountId: string, input: SyncInput): Promise<AutomationsReport> {
  const report = emptyAutomationsReport();
  const pending: PendingAutomationChange[] = [];
  const plans: Plan[] = [];
  const ctx = (side: Side) => ({ funnelName: input.funnelName, settings: side.settings, ids: side.ids });
  for (const wf of input.template.workflows) {
    const id = input.workflows[wf.key];
    if (!id) continue;
    const actual = await getWorkflow(tx, subAccountId, id);
    if (!actual) continue;
    const oldB = normalize(wf.build(ctx(input.prev)), input.withLinkedForms);
    const newB = normalize(wf.build(ctx(input.next)), input.withLinkedForms);
    const plan = planOne(actual, oldB, newB, input, pending, report);
    if (plan) plans.push(plan);
  }
  if (pending.length && !input.confirmed) throw new AutomationChangesNeedConfirm(pending);
  for (const p of plans) {
    try {
      await saveWorkflow(tx, subAccountId, p.id, { name: p.name, trigger: p.trigger, steps: p.steps, exitOn: p.exitOn as never });
      report.updated.push({ id: p.id, name: p.name, changes: p.changes });
    } catch (error) {
      // Checked before anything is written (the steps' own rules, e.g. a "Go to step" that pointed at a removed step).
      if (!(error instanceof ZodError) && !(error instanceof UserFacingError)) throw error;
      const why = error instanceof ZodError ? (error.issues[0]?.message ?? "a step doesn't fit") : error.message;
      report.notUpdated.push({ id: p.id, name: p.name, reason: `Couldn't be updated (${why}), so it was left as it was.` });
    }
  }
  return report;
}

/** The report as a sentence or two for a toast or an MCP answer (empty when nothing changed). */
export function automationsReportText(r: AutomationsReport): string {
  const parts: string[] = [];
  if (r.updated.length) parts.push(`Updated ${r.updated.length} automation${r.updated.length === 1 ? "" : "s"}: ${r.updated.map((u) => `${u.name} (${u.changes.join(", ")})`).join("; ")}.`);
  if (r.notUpdated.length) parts.push(`Not changed: ${r.notUpdated.map((u) => `${u.name}: ${u.reason}`).join(" ")}`);
  return parts.join(" ");
}
