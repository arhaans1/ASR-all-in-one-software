// How a form shows to the visitor (steps, show-if rules, jumps, required answers, custom CSS). No zod here, so
// public forms and pages don't download the schema library; form-schema.ts re-exports all of it.
import type { FieldKind, FormField, FormLayout } from "./form-schema";

export const MAX_FORM_CSS = 20_000;

/** A form's custom CSS, safe inside a <style> element ("<" escaped as CSS allows, so it can't close the element). */
export function safeFormCss(css: string | null | undefined): string {
  return (css ?? "").slice(0, MAX_FORM_CSS).replace(/</g, "\\3c ");
}

export type FormValues = Record<string, string | string[] | undefined>;

/** Kinds whose answer can jump ahead to a later step. */
export const JUMP_KINDS: FieldKind[] = ["select", "radio", "rating"];
/** The jump target meaning "skip the rest and submit". */
export const JUMP_TO_END = "submit";

/**
 * Fields the visitor currently sees, in order: show-if rules and jumps applied. A jump starts at the next
 * step (the next "New step" break; with one question per screen, right after the question) and skips
 * everything up to the target break, or everything left for "submit". Hidden fields (link parameters) are
 * never skipped.
 */
export function visibleFields(fields: FormField[], values: FormValues, layout: FormLayout = "steps"): FormField[] {
  const shown = new Set<string>();
  const out: FormField[] = [];
  let pending: string | null = null;
  let target: string | null = null;
  for (const f of fields) {
    if (pending && (f.kind === "page_break" || layout === "one_per_screen")) {
      target = pending;
      pending = null;
    }
    if (target) {
      if (f.kind === "page_break" && f.id === target) target = null;
      else if (f.kind !== "hidden") continue;
    }
    if (f.showIf) {
      if (!shown.has(f.showIf.fieldId)) continue;
      const v = values[f.showIf.fieldId];
      const matches = Array.isArray(v) ? v.includes(f.showIf.equals) : (v ?? "") === f.showIf.equals;
      if (!matches) continue;
    }
    shown.add(f.id);
    out.push(f);
    if (f.jumps?.length && !target) {
      const v: FormValues[string] = values[f.id];
      const rule: { equals: string; to: string } | undefined = typeof v === "string" && v ? f.jumps.find((j) => j.equals === v) : undefined;
      if (rule) pending = rule.to;
    }
  }
  return out;
}

/** Kinds that hold no answer (layout only). */
export const LAYOUT_KINDS: FieldKind[] = ["heading", "page_break"];

export type FormStep = { title: string | null; fields: FormField[] };

/**
 * The form split into steps at each "New step" break (the break's label titles the step after it).
 * Show-if rules apply; empty steps are dropped. A form with no breaks is one step. With the "one_per_screen"
 * layout every question is its own step (a text block stays with the question after it; hidden fields go in the first).
 */
export function formSteps(fields: FormField[], values: FormValues, layout: FormLayout = "steps"): FormStep[] {
  if (layout === "one_per_screen") {
    const out: FormStep[] = [];
    const hidden: FormField[] = [];
    let pending: FormField[] = [];
    let title: string | null = null;
    for (const f of visibleFields(fields, values, layout)) {
      if (f.kind === "page_break") title = f.label.trim() || null;
      else if (f.kind === "hidden") hidden.push(f);
      else if (f.kind === "heading") pending.push(f);
      else {
        out.push({ title, fields: [...pending, f] });
        pending = [];
        title = null;
      }
    }
    if (pending.length) out.push({ title, fields: pending });
    if (!out.length) return [{ title: null, fields: hidden }];
    out[0]!.fields.unshift(...hidden);
    return out;
  }
  const steps: FormStep[] = [{ title: null, fields: [] }];
  for (const f of visibleFields(fields, values, layout)) {
    if (f.kind === "page_break") steps.push({ title: f.label.trim() || null, fields: [] });
    else steps[steps.length - 1]!.fields.push(f);
  }
  return steps.filter((st) => st.fields.some((f) => f.kind !== "hidden" && f.kind !== "heading") || st.fields.some((f) => f.kind === "heading"));
}

/** Required fields left empty in one step (checked before Next; the server checks everything again). */
export function missingInStep(step: FormStep, values: FormValues): string[] {
  return step.fields
    .filter((f) => f.required && !LAYOUT_KINDS.includes(f.kind) && f.kind !== "hidden")
    .filter((f) => {
      const v = values[f.id];
      const str = (Array.isArray(v) ? v.join(", ") : (v ?? "")).trim();
      return f.kind === "consent" ? str !== "yes" : str === "";
    })
    .map((f) => f.id);
}
