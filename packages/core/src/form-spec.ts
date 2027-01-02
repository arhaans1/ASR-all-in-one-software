import { LEAD_CHECK_MODEL_IDS } from "./form-ai-models";
import type { UserTx } from "@asr/db";
import { z } from "zod";
import { listCustomFields } from "./custom-fields";
import { UserFacingError } from "./errors";
import { CONTACT_FIELD_KINDS, FIELD_KINDS, FORM_PURPOSE_EVENTS, FORM_PURPOSES, MAX_AI_INSTRUCTIONS, NEW_FORM_SETTINGS, OPTION_KINDS, RATING_SCALES, newField, type FieldKind, type FormField, type FormSettings } from "./form-schema";
import { FORM_FILE_TYPES } from "./form-file";
import { formThemeInputSchema, mergeFormTheme } from "./form-theme";
import { mergePopupHeader, popupHeaderInputSchema } from "./popup-header";
import { createForm, getForm, newFieldId, saveForm, saveFormInput, type FormRecord } from "./forms";
import { headlessNames, labelName, normName, resolveHeadlessField } from "./headless-forms";
import { isCountryCode } from "./phone";

/**
 * Building a form from a short description (the MCP tools create_form / update_form): a list of fields
 * by kind and label, and the settings that matter for a landing page. The result goes through the same
 * checks as the form builder (saveFormInput), and questions are saved on the contact like a new form.
 * `formInputNames` tells a custom-designed page (<form data-asr-form>) which input name fills each field.
 */

export const formSpecFieldSchema = z.object({
  /** Stable id (letters, digits, _ and -). Pass the ids from get_form to keep fields when updating. */
  id: z.string().trim().regex(/^[A-Za-z0-9_-]{1,40}$/, "Field ids use letters, digits, _ and - (up to 40)").optional(),
  kind: z.enum(FIELD_KINDS),
  label: z.string().trim().max(300).optional(),
  required: z.boolean().optional(),
  placeholder: z.string().trim().max(200).optional(),
  options: z.array(z.string().trim().min(1).max(200)).max(50).optional(),
  /** kind "rating": 1 to 5 stars ("stars", the default) or a 0 to 10 scale ("nps"). */
  scale: z.enum(["stars", "nps"]).optional(),
  /** kind "custom": the contact custom field it fills (its key, from list_custom_fields). */
  customFieldKey: z.string().trim().max(80).optional(),
  /** kind "hidden": the link parameter it captures, e.g. "coupon". */
  param: z.string().trim().max(60).optional(),
  showIf: z.object({ fieldId: z.string().min(1).max(40), equals: z.string().max(200) }).optional(),
  /** select / radio in a multi-step form: an answer jumps to a later "page_break" (its id) or "submit". */
  jumps: z.array(z.object({ equals: z.string().max(200), to: z.string().min(1).max(40) })).max(50).optional(),
  /** kind "file": the largest file in MB (default 10, at most 25). */
  maxMb: z.number().int().min(1).max(25).optional(),
  maxFiles: z.number().int().min(1).max(5).optional(),
  fileTypes: z.array(z.enum(FORM_FILE_TYPES)).min(1).max(5).optional(),
});
export type FormSpecField = z.input<typeof formSpecFieldSchema>;

export const formSpecSettingsSchema = z
  .object({
    submitLabel: z.string().trim().min(1).max(60),
    successMessage: z.string().trim().max(1000),
    redirectUrl: z.string().trim().max(500).nullable(),
    tags: z.array(z.string().trim().min(1).max(50)).max(20),
    metaEvent: z.string().trim().max(40),
    /** What the form is for; without metaEvent it also sets the Meta event to that purpose's usual one (FORM_PURPOSE_EVENTS). */
    purpose: z.enum(FORM_PURPOSES),
    layout: z.enum(["steps", "one_per_screen"]),
    /** Ignored: every form saves its answers on the contact. Kept so older callers still validate. */
    saveAnswers: z.boolean(),
    /** Where the answers show on the contact: a group named after the form, or Qualifying details. */
    answersGroup: z.enum(["form", "qualifying"]),
    saveFirstStep: z.boolean(),
    validateLeads: z.boolean(),
    /** The next page gets a signed contact link (asr_c) so it can use the person's name (docs/CUSTOM-PAGES.md). */
    contactLink: z.boolean(),
    /** "AI answer check": on or off, good and bad applicants in plain words, and the model (docs/FORMS.md). */
    aiCheck: z.object({ enabled: z.boolean(), instructions: z.string().trim().max(MAX_AI_INSTRUCTIONS), model: z.string().refine((v) => !v || LEAD_CHECK_MODEL_IDS.includes(v), `Pick one of: ${LEAD_CHECK_MODEL_IDS.join(", ")}, or "" for the quick one`) }).partial(),
    primaryColor: z.string().trim().max(20).nullable(),
    /** The country phone fields start on (docs/FORMS.md "Phone country"); null: the account's country, else the visitor's. */
    phoneCountry: z
      .string()
      .trim()
      .toUpperCase()
      .refine((v) => isCountryCode(v), "Use a two-letter country code such as IN")
      .nullable(),
    /** Scored assessments (docs/FORMS.md "Scored surveys"); only the parts given change. */
    scoring: z
      .object({
        enabled: z.boolean(),
        /** Field id → answer → points (choice questions). Replaces all points when given. */
        points: z.record(z.string().max(40), z.record(z.string().max(200), z.number().int().min(-1000).max(1000))),
        /** Score ranges, first match wins; each can add tags, show its own message and redirect. Replaces all outcomes when given. */
        outcomes: z
          .array(
            z.object({
              label: z.string().trim().min(1).max(80),
              min: z.number().int().min(-100000).max(100000),
              max: z.number().int().min(-100000).max(100000),
              tags: z.array(z.string().trim().min(1).max(50)).max(10).optional(),
              message: z.string().trim().max(1000).optional(),
              redirectUrl: z.string().trim().max(500).nullable().optional(),
            }),
          )
          .max(10),
        /** A Number contact custom field the total is saved to (null: none). */
        scoreFieldKey: z.string().trim().max(80).nullable(),
      })
      .partial(),
    /** Disqualify rules: a matching answer sends the lead to the disqualify message / redirect instead. Only the parts given change. */
    disqualify: z
      .object({
        rules: z.array(z.object({ fieldId: z.string().min(1).max(40), equals: z.string().max(200) })).max(20),
        tags: z.array(z.string().trim().min(1).max(50)).max(10),
        message: z.string().trim().max(1000),
        redirectUrl: z.string().trim().max(500).nullable(),
      })
      .partial(),
    /**
     * The form's look (docs/FORMS.md "Design"): preset, matchPage, colours, font, radius, buttonShadow. Only the keys
     * given change; null clears one (back to the preset or the page's look).
     */
    theme: z.record(z.string(), z.unknown()),
    /** The header above the form in a pop-up (docs/FORMS.md "Pop-up header"): title, image, kicker, price, offer. null clears one. */
    popup: z.record(z.string(), z.unknown()),
  })
  .partial();
export type FormSpecSettings = z.input<typeof formSpecSettingsSchema>;

const PREFERRED: Partial<Record<FieldKind, string>> = { full_name: "full_name", first_name: "first_name", last_name: "last_name", email: "email", phone: "phone", company: "company", consent: "consent" };

/**
 * Turns the described fields into form fields: checks custom field keys against the account's contact
 * custom fields, fills default labels, and gives readable ids (the contact field's kind, e.g. "email",
 * when it's free) to fields that have none.
 */
export function buildFormFields(spec: FormSpecField[], customFields: { key: string; label: string; readOnly: boolean }[]): FormField[] {
  const parsed = z.array(formSpecFieldSchema).max(60, "Up to 60 fields").parse(spec);
  const taken = new Set(parsed.map((f) => f.id).filter(Boolean) as string[]);
  return parsed.map((f, i) => {
    const where = `Field ${i + 1}${f.label ? ` ("${f.label}")` : ""}`;
    let id = f.id;
    if (!id) {
      const readable = (CONTACT_FIELD_KINDS as readonly string[]).includes(f.kind) ? f.kind : null;
      id = readable && !taken.has(readable) ? readable : newFieldId();
      while (taken.has(id)) id = newFieldId();
      taken.add(id);
    }
    const base = newField(f.kind, id);
    let label = f.label ?? base.label;
    if (f.kind === "custom") {
      if (!f.customFieldKey) throw new UserFacingError(`${where}: a "custom" field needs customFieldKey (see list_custom_fields).`);
      const def = customFields.find((d) => d.key === f.customFieldKey);
      if (!def) throw new UserFacingError(`${where}: there is no contact custom field with the key "${f.customFieldKey}". Create it with create_custom_field first.`);
      if (def.readOnly) throw new UserFacingError(`${where}: "${def.key}" is filled by the app and can't be on a form.`);
      label = f.label ?? def.label;
    }
    if (f.kind === "hidden" && !f.param) throw new UserFacingError(`${where}: a hidden field needs param (the link parameter, e.g. coupon).`);
    if (OPTION_KINDS.includes(f.kind) && !f.options?.length) throw new UserFacingError(`${where}: a ${f.kind} question needs options.`);
    return {
      ...base,
      label,
      required: f.required ?? base.required,
      placeholder: f.placeholder || null,
      options: OPTION_KINDS.includes(f.kind) ? f.options! : f.kind === "rating" ? [...RATING_SCALES[f.scale ?? "stars"]] : [],
      customFieldKey: f.kind === "custom" ? f.customFieldKey! : null,
      param: f.kind === "hidden" ? f.param! : null,
      showIf: f.showIf ?? null,
      ...(f.jumps?.length ? { jumps: f.jumps } : {}),
      ...(f.kind === "file" && f.maxMb ? { maxMb: f.maxMb } : {}),
      ...(f.kind === "file" && f.maxFiles && f.maxFiles > 1 ? { maxFiles: f.maxFiles } : {}),
      ...(f.kind === "file" && f.fileTypes?.length ? { fileTypes: [...new Set(f.fileTypes)] } : {}),
    };
  });
}

export type FormInputName = { id: string; kind: FieldKind; label: string; required: boolean; options: string[]; inputName: string; alsoAccepted: string[] };

/**
 * For each answerable field, the input name a custom-designed form should use (the contact field's
 * name, the custom field key, the link parameter, or the label in snake_case), checked to fill that
 * very field; the field's id when nothing else is unique.
 */
export function formInputNames(fields: FormField[]): FormInputName[] {
  const form = { fields };
  return fields
    .filter((f) => f.kind !== "heading" && f.kind !== "page_break")
    .map((f) => {
      const candidates = [PREFERRED[f.kind], f.customFieldKey && normName(f.customFieldKey), f.kind === "hidden" && f.param ? normName(f.param) : null, f.label ? labelName(f.label) : null].filter(Boolean) as string[];
      const inputName = candidates.find((c) => resolveHeadlessField(form, c)?.id === f.id) ?? f.id;
      const alsoAccepted = headlessNames(f).filter((n) => n !== inputName && resolveHeadlessField(form, n)?.id === f.id);
      return { id: f.id, kind: f.kind, label: f.label, required: f.required, options: f.options, inputName, alsoAccepted };
    });
}

/** A starting <form data-asr-form> for a custom page, with one input per field. */
export function headlessFormSnippet(formId: string, fields: FormField[], submitLabel: string): string {
  const esc = (v: string) => v.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
  const lines = formInputNames(fields).map((f) => {
    const req = f.required ? " required" : "";
    if (f.kind === "hidden") return `  <input type="hidden" name="${f.inputName}">`;
    if (f.kind === "select" || f.kind === "radio" || f.kind === "rating") return `  <select name="${f.inputName}"${req}>${f.options.map((o) => `<option>${esc(o)}</option>`).join("")}</select>`;
    if (f.kind === "checkboxes") return f.options.map((o) => `  <label><input type="checkbox" name="${f.inputName}" value="${esc(o)}"> ${esc(o)}</label>`).join("\n");
    if (f.kind === "consent") return `  <label><input type="checkbox" name="${f.inputName}"${req}> ${esc(f.label)}</label>`;
    if (f.kind === "textarea") return `  <textarea name="${f.inputName}" placeholder="${esc(f.label)}"${req}></textarea>`;
    const type = f.kind === "email" ? "email" : f.kind === "phone" ? "tel" : f.kind === "date" ? "date" : f.kind === "number" ? "number" : "text";
    return `  <input type="${type}" name="${f.inputName}" placeholder="${esc(f.label)}"${req}>`;
  });
  return [`<form data-asr-form="${formId}">`, ...lines, `  <button type="submit">${esc(submitLabel)}</button>`, `</form>`].join("\n");
}

function mergeSettings(current: FormSettings, patch: FormSpecSettings | undefined): FormSettings {
  const { scoring, disqualify, theme, popup, aiCheck, ...p } = formSpecSettingsSchema.parse(patch ?? {});
  const defined = <T extends object>(o: T) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
  const next = { ...current, ...defined(p), ...(p.redirectUrl === "" ? { redirectUrl: null } : {}) } as FormSettings;
  // A purpose without an event: the purpose's usual event (Other keeps the event as it is).
  if (p.purpose && p.metaEvent === undefined) next.metaEvent = FORM_PURPOSE_EVENTS[p.purpose] ?? next.metaEvent;
  if (scoring) {
    const { outcomes, ...rest } = scoring;
    next.scoring = {
      ...current.scoring,
      ...defined(rest),
      ...(outcomes ? { outcomes: outcomes.map((o) => ({ label: o.label, min: o.min, max: o.max, tags: o.tags ?? [], message: o.message ?? "", redirectUrl: o.redirectUrl || null })) } : {}),
      // Turning scoring on via the tools with points given and no explicit flag: on.
      ...(rest.enabled === undefined && rest.points && Object.keys(rest.points).length ? { enabled: true } : {}),
    };
  }
  if (aiCheck) next.aiCheck = { ...current.aiCheck, ...Object.fromEntries(Object.entries(aiCheck).filter(([, v]) => v !== undefined)) };
  if (theme) {
    const given = Object.fromEntries(Object.entries(theme).filter(([, v]) => v !== null && v !== undefined));
    const checked = formThemeInputSchema.strict().safeParse(given);
    if (!checked.success) throw new UserFacingError(`Theme: ${checked.error.issues.map((i) => `${i.path.join(".") || "theme"}: ${i.message}`).join("; ")}`);
    next.theme = mergeFormTheme(current.theme, { ...theme, ...checked.data });
  }
  if (popup) {
    const given = Object.fromEntries(Object.entries(popup).filter(([, v]) => v !== null && v !== undefined));
    const checked = popupHeaderInputSchema.safeParse(given);
    if (!checked.success) throw new UserFacingError(`Pop-up header: ${checked.error.issues.map((i) => `${i.path.join(".") || "popup"}: ${i.message}`).join("; ")}`);
    next.popup = mergePopupHeader(current.popup, { ...popup, ...checked.data });
  }
  if (disqualify) next.disqualify = { ...current.disqualify, ...defined(disqualify), ...(disqualify.redirectUrl === "" ? { redirectUrl: null } : {}) };
  return next;
}

/**
 * Checks a described new form without saving it (also used by "Build with AI" before it saves): fields against the
 * account's contact custom fields, an email or phone question, and the form builder's own checks. Throws ZodError or
 * UserFacingError.
 */
export function checkNewFormSpec(input: { name: string; fields: FormSpecField[]; settings?: FormSpecSettings }, customFields: { key: string; label: string; readOnly: boolean }[]) {
  const fields = buildFormFields(input.fields, customFields);
  if (!fields.some((f) => f.kind === "email" || f.kind === "phone")) throw new UserFacingError("A form needs an email or phone field, so each lead becomes a contact.");
  return saveFormInput.parse({ name: input.name, fields, settings: mergeSettings(NEW_FORM_SETTINGS, input.settings) });
}

type Scope = { agencyId: string; subAccountId: string; userId: string };

/** Creates a form from a description. Returns the saved form (questions mapped to contact fields). */
export async function createFormFromSpec(tx: UserTx, scope: Scope, input: { name: string; fields: FormSpecField[]; settings?: FormSpecSettings }): Promise<FormRecord> {
  const data = checkNewFormSpec(input, await listCustomFields(tx, scope.subAccountId));
  const id = await createForm(tx, scope, data.name, { fields: data.fields, settings: data.settings });
  return (await getForm(tx, scope.subAccountId, id))!;
}

/**
 * Changes a form: a new name, the whole field list (pass the ids from get_form to keep fields and
 * their saved answers), and/or some settings. Anything left out stays as it is.
 */
export async function updateFormFromSpec(tx: UserTx, subAccountId: string, formId: string, input: { name?: string; fields?: FormSpecField[]; settings?: FormSpecSettings }): Promise<FormRecord> {
  const form = await getForm(tx, subAccountId, formId);
  if (!form) throw new UserFacingError("No form with that id.");
  let fields = form.fields;
  if (input.fields) {
    const defs = await listCustomFields(tx, subAccountId);
    const built = buildFormFields(input.fields, defs);
    // A kept field keeps the custom field its answers are saved to.
    const old = new Map(form.fields.map((f) => [f.id, f]));
    fields = built.map((f) => (f.kind !== "custom" && old.get(f.id)?.kind === f.kind ? { ...f, customFieldKey: old.get(f.id)!.customFieldKey } : f));
    if (!fields.some((f) => f.kind === "email" || f.kind === "phone")) throw new UserFacingError("A form needs an email or phone field, so each lead becomes a contact.");
  }
  await saveForm(tx, subAccountId, formId, { name: input.name ?? form.name, fields, settings: mergeSettings(form.settings, input.settings) });
  return (await getForm(tx, subAccountId, formId))!;
}
