import { z } from "zod";
import { isValidMetaEventName } from "./meta-event-schema";
import type { CustomFieldType } from "./field-types";

/** Browser-safe form definitions: field kinds, settings and show/hide logic. */

export const CONTACT_FIELD_KINDS = ["full_name", "first_name", "last_name", "email", "phone", "company"] as const;
export const QUESTION_KINDS = ["text", "textarea", "select", "radio", "checkboxes", "date", "number", "rating", "consent", "signature"] as const;
export const FIELD_KINDS = [...CONTACT_FIELD_KINDS, "custom", ...QUESTION_KINDS, "hidden", "heading", "page_break"] as const;
export type FieldKind = (typeof FIELD_KINDS)[number];

export const FIELD_KIND_LABELS: Record<FieldKind, string> = {
  full_name: "Full name",
  first_name: "First name",
  last_name: "Last name",
  email: "Email",
  phone: "Phone",
  company: "Company",
  custom: "Contact custom field",
  text: "Short answer",
  textarea: "Long answer",
  select: "Dropdown",
  radio: "Single choice",
  checkboxes: "Multiple choice",
  date: "Date",
  number: "Number",
  rating: "Rating (stars or 0–10)",
  consent: "Consent checkbox",
  signature: "Signature (drawn)",
  hidden: "Hidden (from link)",
  heading: "Text / heading",
  page_break: "New step (multi-step form)",
};

export const OPTION_KINDS: FieldKind[] = ["select", "radio", "checkboxes"];

/**
 * Rating questions keep their scale as their choices ("1".."5" for stars, "0".."10" for a 0–10 / NPS
 * scale), so show-if conditions, disqualify rules, survey points and jumps work on them like on choices.
 */
export type RatingScale = "stars" | "nps";
export const RATING_SCALES: Record<RatingScale, readonly string[]> = {
  stars: ["1", "2", "3", "4", "5"],
  nps: ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9", "10"],
};
export const RATING_SCALE_LABELS: Record<RatingScale, string> = { stars: "1 to 5 stars", nps: "0 to 10 (how likely to recommend)" };
export const ratingScale = (f: Pick<FormField, "options">): RatingScale => (f.options.length === RATING_SCALES.nps.length ? "nps" : "stars");
export const isRatingScale = (options: string[]) => Object.values(RATING_SCALES).some((s) => s.length === options.length && s.every((v, i) => options[i] === v));
/** Kinds whose answer is one of `options` (what conditions, rules, points and jumps can use). */
export const CHOICE_KINDS: FieldKind[] = ["select", "radio", "checkboxes", "rating"];

/**
 * "Save answers on the contact": the question kinds saved to a contact custom field, and the field
 * type each one gets. Consent, hidden, heading and the contact's own fields are not mapped.
 */
export const ANSWER_FIELD_TYPES: Partial<Record<FieldKind, Extract<CustomFieldType, "text" | "textarea" | "select" | "radio" | "multi_select" | "date" | "number">>> = {
  text: "text",
  textarea: "textarea",
  select: "select",
  radio: "radio",
  checkboxes: "multi_select",
  date: "date",
  number: "number",
  rating: "number",
};

export const formFieldSchema = z.object({
  id: z.string().min(1).max(40),
  kind: z.enum(FIELD_KINDS),
  label: z.string().trim().max(300),
  placeholder: z.string().max(200).nullable(),
  required: z.boolean(),
  options: z.array(z.string().trim().min(1).max(200)).max(50),
  /**
   * For kind "custom": the contact custom field it fills. For questions (text, choices, date, number)
   * of a form that saves answers on the contact: the field the answer is saved to (set on save).
   */
  customFieldKey: z.string().max(80).nullable(),
  /** For kind "hidden": the link parameter to capture, e.g. "utm_source". */
  param: z.string().max(60).nullable(),
  /** Show this field only when another field has this value. */
  showIf: z.object({ fieldId: z.string(), equals: z.string() }).nullable(),
  /**
   * Single-choice questions (dropdown, single choice) in multi-step forms: an answer jumps ahead to a later
   * step (the id of its "New step" break) or straight to the end ("submit"), skipping the steps between.
   */
  jumps: z.array(z.object({ equals: z.string().max(200), to: z.string().min(1).max(40) })).max(50).optional(),
});
export type FormField = z.infer<typeof formFieldSchema>;

export const disqualifySchema = z.object({
  /** Any matching rule disqualifies the lead. */
  rules: z.array(z.object({ fieldId: z.string(), equals: z.string() })).max(20),
  tags: z.array(z.string().trim().min(1).max(50)).max(10),
  message: z.string().trim().max(1000),
  redirectUrl: z.string().trim().max(500).nullable(),
});
export type DisqualifySettings = z.infer<typeof disqualifySchema>;
export const DEFAULT_DISQUALIFY: DisqualifySettings = {
  rules: [],
  tags: ["disqualified"],
  message: "Thanks for your interest. Unfortunately this isn't the right fit for you right now.",
  redirectUrl: null,
};

export const notifySchema = z.object({
  /** Team members emailed on every new response (people who can work in this client account). */
  userIds: z.array(z.string().uuid()).max(20),
});
export type NotifySettings = z.infer<typeof notifySchema>;

/** Confirmation email to the person who filled the form in (docs/FORMS.md "Confirmation email"). */
export const confirmationSchema = z.object({
  enabled: z.boolean(),
  subject: z.string().trim().max(200),
  body: z.string().max(5000),
});
export type ConfirmationSettings = z.infer<typeof confirmationSchema>;
export const DEFAULT_CONFIRMATION: ConfirmationSettings = { enabled: false, subject: "", body: "" };

/** Scored surveys (docs/FORMS.md "Scored surveys"): points per answer, and outcomes by total score. */
export const scoringOutcomeSchema = z.object({
  label: z.string().trim().min(1).max(80),
  min: z.number().int().min(-100000).max(100000),
  max: z.number().int().min(-100000).max(100000),
  tags: z.array(z.string().trim().min(1).max(50)).max(10),
  /** Shown after submitting instead of the form's message ({{score}} and {{outcome}} filled in); empty: the form's message. */
  message: z.string().trim().max(1000),
  redirectUrl: z.string().trim().max(500).nullable(),
});
export type ScoringOutcome = z.infer<typeof scoringOutcomeSchema>;
export const scoringSchema = z.object({
  enabled: z.boolean(),
  /** Field id → answer → points (choice questions; renaming an answer drops its points). */
  points: z.record(z.string().max(40), z.record(z.string().max(200), z.number().int().min(-1000).max(1000))),
  /** Checked in order: the first whose range holds the score wins. */
  outcomes: z.array(scoringOutcomeSchema).max(10),
  /** A number contact field the total is saved to (optional). */
  scoreFieldKey: z.string().max(80).nullable(),
});
export type ScoringSettings = z.infer<typeof scoringSchema>;
export const DEFAULT_SCORING: ScoringSettings = { enabled: false, points: {}, outcomes: [], scoreFieldKey: null };

/** Total points for the answers the visitor could see. */
export function surveyScore(fields: FormField[], scoring: ScoringSettings, values: FormValues, layout: FormLayout = "steps"): number {
  let total = 0;
  for (const f of visibleFields(fields, values, layout)) {
    const table = scoring.points[f.id];
    if (!table) continue;
    const v = values[f.id];
    for (const picked of Array.isArray(v) ? v : v ? [v] : []) total += table[picked] ?? 0;
  }
  return total;
}

/** Index of the outcome for a score (the first whose range holds it), or null. */
export function surveyOutcome(scoring: ScoringSettings, score: number): number | null {
  const i = scoring.outcomes.findIndex((o) => score >= Math.min(o.min, o.max) && score <= Math.max(o.min, o.max));
  return i < 0 ? null : i;
}

/** {{score}} and {{outcome}} in a thank-you message. */
export const fillScore = (text: string, score: number, outcome: string) => text.replace(/\{\{\s*score\s*\}\}/g, String(score)).replace(/\{\{\s*outcome\s*\}\}/g, outcome);

export const FORM_LAYOUTS = ["steps", "one_per_screen"] as const;
export type FormLayout = (typeof FORM_LAYOUTS)[number];
export const MAX_FORM_CSS = 20_000;

/** A form's custom CSS, safe inside a <style> element ("<" escaped as CSS allows, so it can't close the element). */
export function safeFormCss(css: string | null | undefined): string {
  return (css ?? "").slice(0, MAX_FORM_CSS).replace(/</g, "\\3c ");
}

export const formSettingsSchema = z.object({
  submitLabel: z.string().trim().min(1).max(60),
  successMessage: z.string().trim().max(1000),
  redirectUrl: z.string().trim().max(500).nullable(),
  tags: z.array(z.string().trim().min(1).max(50)).max(20),
  primaryColor: z.string().nullable(),
  disqualify: disqualifySchema.default(DEFAULT_DISQUALIFY),
  notify: notifySchema.default({ userIds: [] }),
  confirmation: confirmationSchema.default(DEFAULT_CONFIRMATION),
  /**
   * Lead validation (docs/FORMS.md): emails must be real (syntax, mail servers, no throwaway
   * domains, no lookalikes of the big providers) and phones valid, not junk. On unless switched off:
   * a form saved before the setting existed has it on too (only an explicit false turns it off).
   */
  validateLeads: z.boolean().default(true),
  /** Require a one-time code sent to the phone (only when an OTP provider is registered; off by default). */
  verifyPhoneOtp: z.boolean().default(false),
  /**
   * Multi-step forms: save the lead (contact) as soon as the first step is done, before the
   * questions, and fire "Started a form" automations. The full answers still arrive on submit.
   */
  saveFirstStep: z.boolean().default(false),
  /**
   * Save each question's answer in its own contact custom field (made automatically, in a group named
   * after the form or in "Qualifying details"). On for new forms; older forms stay off until switched on.
   */
  saveAnswers: z.boolean().default(false),
  answersGroup: z.enum(["form", "qualifying"]).default("form"),
  /**
   * The Meta event a submission counts as (T7): the browser Pixel fires it with the submission's
   * event id and the automatic server event uses the same name, so Meta counts it once.
   */
  metaEvent: z.string().trim().max(40).refine(isValidMetaEventName, "Use a standard event or letters, digits and _ (start with a letter)").catch("Lead").default("Lead"),
  /** "steps": one screen per "New step" break (all on one screen without breaks); "one_per_screen": one question at a time. */
  layout: z.enum(FORM_LAYOUTS).catch("steps").default("steps"),
  /** The form's own CSS (docs/FORMS.md "Design"), applied to the built-in form; selectors start with .asr-form. */
  customCss: z.string().max(MAX_FORM_CSS).catch("").default(""),
  scoring: scoringSchema.default(DEFAULT_SCORING),
});
export type FormSettings = z.infer<typeof formSettingsSchema>;

export const DEFAULT_FORM_SETTINGS: FormSettings = {
  submitLabel: "Submit",
  successMessage: "Thank you! We'll be in touch soon.",
  redirectUrl: null,
  tags: [],
  primaryColor: null,
  disqualify: DEFAULT_DISQUALIFY,
  notify: { userIds: [] },
  confirmation: DEFAULT_CONFIRMATION,
  validateLeads: true,
  verifyPhoneOtp: false,
  saveFirstStep: false,
  saveAnswers: false,
  answersGroup: "form",
  metaEvent: "Lead",
  layout: "steps",
  customCss: "",
  scoring: DEFAULT_SCORING,
};

/** What a brand-new form starts with: as the defaults, with saving answers on. */
export const NEW_FORM_SETTINGS: FormSettings = { ...DEFAULT_FORM_SETTINGS, saveAnswers: true };

export function newField(kind: FieldKind, id: string): FormField {
  const label =
    kind === "heading" ? "A short note for the visitor" : kind === "consent" ? "I agree to be contacted about my enquiry." : kind === "page_break" ? "A few more details" : FIELD_KIND_LABELS[kind];
  return {
    id,
    kind,
    label,
    placeholder: null,
    required: kind === "email",
    options: OPTION_KINDS.includes(kind) ? ["Option 1", "Option 2"] : kind === "rating" ? [...RATING_SCALES.stars] : [],
    customFieldKey: null,
    param: kind === "hidden" ? "utm_source" : null,
    showIf: null,
  };
}

export const DEFAULT_FIELDS: FormField[] = [
  { ...newField("first_name", "f1"), required: true },
  newField("email", "f2"),
  newField("phone", "f3"),
  { ...newField("textarea", "f4"), label: "How can we help?" },
];

/** The usual popup / funnel opt-in form: name, phone, email, consent, plus hidden UTM fields from the link. */
export const POPUP_FORM_FIELDS: FormField[] = [
  { ...newField("first_name", "name"), label: "Name", placeholder: "Your name", required: true },
  { ...newField("phone", "phone"), label: "WhatsApp number", required: true },
  { ...newField("email", "email"), placeholder: "you@example.com", required: true },
  { ...newField("consent", "consent"), label: "I agree to receive updates about this by WhatsApp, SMS and email.", required: true },
  // No UTM hidden fields: the native tracker captures every tracking parameter on every form
  // (forms made earlier keep theirs; their values aren't stored twice).
];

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

/** True when a field the visitor could see has an answer matching a disqualify rule. */
export function isDisqualified(fields: FormField[], disqualify: DisqualifySettings, values: FormValues, layout: FormLayout = "steps"): boolean {
  const shown = new Set(visibleFields(fields, values, layout).map((f) => f.id));
  return disqualify.rules.some((r) => {
    if (!shown.has(r.fieldId) || !r.equals) return false;
    const v = values[r.fieldId];
    return Array.isArray(v) ? v.includes(r.equals) : (v ?? "").trim() === r.equals;
  });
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
