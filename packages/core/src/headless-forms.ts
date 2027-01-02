import type { UserTx } from "@asr/db";
import { UserFacingError } from "./errors";
import type { FormField, FormValues } from "./form-schema";
import { checkFormField, FormValidationError, getPublicForm, submitForm, type LeadCheckOptions, type PublicForm } from "./forms";
import { CONTACT_KEYS } from "./pages";
import type { TrackingValues } from "./tracking";
import { labelName, normName } from "./input-names";
import { isTrackingKey } from "./tracking-fields";

/**
 * Headless forms (docs/CUSTOM-PAGES.md): a custom-designed <form data-asr-form="<form id>"> posts its inputs
 * by name into one of our forms. Names are matched to the form's fields, then the submission goes through
 * the same path as the built-in form (validation, lead checks, contact matching, tags, automations,
 * tracking, Meta events). Accepted names per field:
 * - its id (shown in the form builder);
 * - contact fields: `email`, `phone` (also `mobile`, `whatsapp`, …), `first_name`, `last_name`, `name` / `full_name`
 *   (split into first and last name), `company`, `consent` (also `agree`, `terms`);
 * - a contact custom field or a question saved on the contact: its field key (e.g. `city`);
 * - a hidden field: its link parameter (e.g. `coupon`);
 * - any question: its label in snake_case ("What's your budget?" → `whats_your_budget`).
 * Phone country: `<phone input name>_country` or `country_code` (two letters, e.g. IN). Tracking inputs
 * (utm_*, fbclid, fbc…) are read as tracking. Inputs starting with "_" are controls. Anything else is kept
 * with the submission (up to 10 values).
 */

const COMPANY = new Set(["company", "company_name", "business", "business_name", "organisation", "organization"]);
export { labelName, normName };

/** The input names that fill a field (normalised), most specific first. */
export function headlessNames(f: FormField): string[] {
  const out: string[] = [normName(f.id)];
  if (f.kind === "email" || f.kind === "phone" || f.kind === "first_name" || f.kind === "last_name") {
    for (const [alias, as] of Object.entries(CONTACT_KEYS)) if (as === f.kind) out.push(alias);
  }
  if (f.kind === "full_name") for (const [alias, as] of Object.entries(CONTACT_KEYS)) if (as === "name") out.push(alias);
  if (f.kind === "company") out.push(...COMPANY);
  if (f.kind === "consent") out.push("consent", "agree", "terms");
  if (f.customFieldKey) out.push(normName(f.customFieldKey));
  if (f.kind === "hidden" && f.param) out.push(normName(f.param));
  if (f.kind !== "heading" && f.kind !== "page_break" && f.label) {
    const l = labelName(f.label);
    if (l) out.push(l);
  }
  return [...new Set(out)];
}

const ANSWERABLE = (f: FormField) => f.kind !== "heading" && f.kind !== "page_break";

/** The form field an input name fills (exact id first, then the field kinds above). */
export function resolveHeadlessField(form: Pick<PublicForm, "fields">, name: string): FormField | null {
  const fields = form.fields.filter(ANSWERABLE);
  const exact = fields.find((f) => f.id === name);
  if (exact) return exact;
  const n = normName(name);
  for (const f of fields) if (headlessNames(f).includes(n)) return f;
  return null;
}

const TRUE = /^(on|yes|true|1|checked|agree|agreed)$/i;
type Raw = Record<string, string | string[] | undefined>;

/**
 * Maps a custom form's inputs onto the form's fields. `names`: field id → the input name it came from
 * (to put errors back next to the right input). `extras`: inputs no field takes.
 */
export function headlessFormValues(form: Pick<PublicForm, "fields">, raw: Raw) {
  const values: FormValues = {};
  const names: Record<string, string> = {};
  const extras: Record<string, string> = {};
  const fields = form.fields.filter(ANSWERABLE);
  const byKind = (k: FormField["kind"]) => fields.find((f) => f.kind === k);
  const put = (f: FormField, name: string, v: string | string[]) => {
    if (values[f.id] !== undefined && values[f.id] !== "") return;
    let value: string | string[] = v;
    if (f.kind === "checkboxes") value = (Array.isArray(v) ? v : v.split(/\s*,\s*/)).map((x) => x.trim()).filter(Boolean).slice(0, 50);
    else if (Array.isArray(v)) value = v.join(", ");
    if (f.kind === "consent") value = TRUE.test(String(value).trim()) ? "yes" : "";
    values[f.id] = value;
    names[f.id] = name;
  };
  const country: Record<string, string> = {};
  for (const [name, rawValue] of Object.entries(raw).slice(0, 150)) {
    if (rawValue === undefined || name.startsWith("_") || name.length > 80) continue;
    const v = Array.isArray(rawValue) ? rawValue.map((x) => String(x).slice(0, 5000)) : String(rawValue).slice(0, 5000);
    const n = normName(name);
    if (n.endsWith("_country") || n === "country_code") {
      if (typeof v === "string") country[n] = v.trim().toUpperCase().slice(0, 2);
      continue;
    }
    const f = resolveHeadlessField(form, name);
    if (f) {
      put(f, name, v);
      continue;
    }
    // "name" / "full_name" into first and last name fields.
    if (CONTACT_KEYS[n] === "name" && typeof v === "string" && v.trim()) {
      const [first, ...rest] = v.trim().split(/\s+/);
      const fn = byKind("first_name");
      const ln = byKind("last_name");
      // Without a last name field the whole name goes in the first name.
      if (fn) put(fn, name, ln ? first! : v.trim());
      if (ln && rest.length) put(ln, name, rest.join(" "));
      if (fn || ln) continue;
    }
    if (isTrackingKey(n) || n === "event_id" || n === "hp" || n === "company_website") continue;
    if (Object.keys(extras).length < 10 && typeof v === "string" && v.trim()) extras[n.replace(/[^a-z_]/g, "").slice(0, 34) || "field"] = v.trim().slice(0, 300);
  }
  for (const f of fields) {
    if (f.kind !== "phone" || values[f.id] === undefined) continue;
    const c = country[`${normName(names[f.id]!)}_country`] ?? country.country_code ?? country.phone_country;
    if (c && /^[A-Z]{2}$/.test(c)) values[`${f.id}__country`] = c;
  }
  return { values, names, extras };
}

/** Field errors keyed by the visitor's input names (the field id when the input isn't known). */
export function errorsByName(errors: Record<string, string>, names: Record<string, string>, form: Pick<PublicForm, "fields">) {
  const out: Record<string, string> = {};
  for (const [id, message] of Object.entries(errors)) {
    if (!message) continue;
    const f = form.fields.find((x) => x.id === id);
    out[names[id] ?? (f ? headlessNames(f)[1] ?? id : id)] = message;
  }
  return out;
}

export class HeadlessValidationError extends UserFacingError {
  constructor(public fieldErrors: Record<string, string>) {
    super("Please check the highlighted fields.");
  }
}

/** For visitors (withAnon): a custom form's submission into one of our forms. Same result as submitForm. */
export async function submitHeadlessForm(tx: UserTx, formId: string, raw: Raw, meta: Record<string, string>, leadOpts: LeadCheckOptions = {}, tracking: TrackingValues = {}, fixSubmissionId: string | null = null) {
  if (!/^[0-9a-f-]{36}$/i.test(formId)) throw new UserFacingError("This form isn't available.");
  const form = await getPublicForm(tx, formId);
  if (!form || form.status !== "active") throw new UserFacingError("This form isn't accepting responses right now.");
  const { values, names, extras } = headlessFormValues(form, raw);
  const allMeta: Record<string, string> = { ...meta };
  for (const [k, v] of Object.entries(extras)) allMeta[`x_${k}`] = v;
  try {
    const result = await submitForm(tx, formId, values, allMeta, leadOpts, tracking, null, fixSubmissionId);
    // `reviewErrors`: the AI answer check's reasons next to the page's own inputs.
    return { ...result, metaEvent: form.settings.metaEvent || "Lead", reviewErrors: (reasons: Record<string, string>) => errorsByName(reasons, names, form) };
  } catch (error) {
    if (error instanceof FormValidationError) throw new HeadlessValidationError(errorsByName(error.fieldErrors, names, form));
    throw error;
  }
}

/** Lead validation for one input of a custom form, by its name (email and phone inputs). */
export async function checkHeadlessField(form: PublicForm, name: string, value: string, country: unknown) {
  const f = resolveHeadlessField(form, name);
  if (!f || (f.kind !== "email" && f.kind !== "phone")) return { ok: true as const };
  return checkFormField(form, f.id, value, country);
}
