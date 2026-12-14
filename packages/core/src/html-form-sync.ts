import type { UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { Parser } from "htmlparser2";
import { UserFacingError } from "./errors";
import { buildFormFields, checkNewFormSpec, type FormSpecField } from "./form-spec";
import { QUESTION_KINDS, scoringOutcomeSchema, type FieldKind, type FormField, type FormSettings, type ScoringOutcome } from "./form-schema";
import { createForm, getForm, saveForm, saveFormInput } from "./forms";
import { ZodError } from "zod";
import { labelName, normName, resolveHeadlessField } from "./headless-forms";
import { createCustomField, listCustomFields } from "./custom-fields";
import { isTrackingKey } from "./tracking-fields";

/**
 * Forms from custom HTML (docs/CUSTOM-PAGES.md "Forms from your HTML"). When a custom page is saved, each
 * `<form data-asr-form="…">` in it is matched to a form in Forms, built from the HTML's own inputs:
 *
 * - `data-asr-form="auto"` (with `data-asr-form-name` or `name` for its name) creates the form the first time; the page
 *   is saved with the new form's id in place of "auto", so later saves update the same form.
 * - `data-asr-form="<form id>"` adds the inputs the form doesn't have yet as new fields, and fields the HTML no longer
 *   has stop being required (never removed: their answers stay).
 *
 * Each input name is a field: email / phone / name / first_name / last_name / company (and their usual spellings) are
 * the contact's own fields; every other input is a question whose answers are saved on the contact in a custom field
 * keyed by the input name (created when missing); hidden inputs capture that link parameter. Choices come from
 * `<select>` options, radio and checkbox values. Inputs starting with "_" and tracking inputs (utm_*, fbclid…) are
 * left out. Nothing here blocks saving the page: problems come back as warnings.
 */

export type DetectedInput = { name: string; kind: FieldKind; label: string; required: boolean; options: string[]; /** Answer → points from data-asr-score. */ scores: Record<string, number> };
export type DetectedForm = { ref: string; name: string | null; inputs: DetectedInput[]; /** The form's data-asr-outcomes JSON, unchecked. */ outcomes: string | null };

export type FormSyncResult = {
  formId: string | null;
  name: string;
  created: boolean;
  updated: boolean;
  fields: { input: string; fieldId: string; kind: FieldKind; label: string; contactField: string | null }[];
  warnings: string[];
};

const CONTACT: Record<string, FieldKind> = {
  email: "email", email_address: "email", mail: "email",
  phone: "phone", phone_number: "phone", mobile: "phone", mobile_number: "phone", whatsapp: "phone", whatsapp_number: "phone", tel: "phone", telephone: "phone",
  name: "full_name", full_name: "full_name", fullname: "full_name", your_name: "full_name",
  first_name: "first_name", firstname: "first_name", fname: "first_name",
  last_name: "last_name", lastname: "last_name", lname: "last_name", surname: "last_name",
  company: "company", company_name: "company", business: "company", business_name: "company", organisation: "company", organization: "company",
};
const SKIP_TYPES = new Set(["submit", "button", "reset", "image", "file", "password"]);
const MAX_FORMS = 10;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const clean = (s: string) => s.replace(/\s+/g, " ").trim();
const humanize = (name: string) => {
  const s = name.replace(/[_-]+/g, " ").trim();
  return s ? s[0]!.toUpperCase() + s.slice(1) : "Answer";
};

/** The `<form data-asr-form>` forms in a page and their inputs, in order (at most 10). */
export function detectHtmlForms(html: string): DetectedForm[] {
  type Raw = { name: string; tag: string; type: string; required: boolean; value: string; options: string[]; label: string; wrap: string; group: string; placeholder: string; id: string; score: number | null; scores: Record<string, number> };
  type Open = { ref: string; name: string | null; inputs: Raw[]; depth: number; outcomes: string | null };
  const forms: DetectedForm[] = [];
  const labelsFor = new Map<string, string>();
  let form: Open | null = null;
  let depth = 0;
  let label: { for: string | null; text: string; inputs: Raw[] } | null = null;
  let select: Raw | null = null;
  let option: { value: string | null; text: string; score: number | null } | null = null;
  const fieldsets: { legend: string; inputs: Raw[] }[] = [];
  let legend = false;
  const finish = (f: Open) => {
    const byName = new Map<string, DetectedInput>();
    const scoreOf = (r: Raw) => {
      if (r.score !== null && r.value) r.scores[r.value] = r.score;
      return r.scores;
    };
    for (const r of f.inputs) {
      const n = normName(r.name);
      const choice = r.type === "radio" || r.type === "checkbox";
      const lbl = clean(choice ? r.label || r.group : r.label || r.wrap || labelsFor.get(r.id) || r.placeholder);
      const prev = byName.get(n);
      if (prev) {
        // Radios and checkboxes with the same name are one question with choices.
        if (r.type === "radio" || r.type === "checkbox") {
          if (r.type === "checkbox") prev.kind = "checkboxes";
          if (r.value && !prev.options.includes(r.value)) prev.options.push(r.value);
          Object.assign(prev.scores, scoreOf(r));
          prev.required ||= r.required;
        }
        continue;
      }
      byName.set(n, { name: r.name, kind: kindOf(n, r), label: lbl, required: r.required, options: r.tag === "select" ? r.options : (r.type === "radio" || r.type === "checkbox") && r.value ? [r.value] : [], scores: { ...scoreOf(r) } });
    }
    const inputs = [...byName.values()].map((i) => {
      // A single checkbox is a yes / no question (consent when it's about terms or updates).
      if (i.kind === "checkboxes" && i.options.length === 1 && !i.label) return { ...i, kind: "consent" as FieldKind, label: i.options[0]!, options: [] };
      return { ...i, label: i.label || humanize(i.name) };
    });
    if (forms.length < MAX_FORMS) forms.push({ ref: f.ref, name: f.name, inputs, outcomes: f.outcomes });
  };
  const parser = new Parser(
    {
      onopentag(tag, a) {
        depth++;
        if (tag === "form" && a["data-asr-form"] !== undefined && !form) {
          form = { ref: a["data-asr-form"].trim(), name: (a["data-asr-form-name"] ?? a.name ?? a["aria-label"] ?? "").trim() || null, inputs: [], depth, outcomes: a["data-asr-outcomes"]?.trim() || null };
          return;
        }
        if (tag === "label") label = { for: a.for ?? null, text: "", inputs: [] };
        if (tag === "fieldset") fieldsets.push({ legend: "", inputs: [] });
        if (tag === "legend") legend = true;
        if (!form) return;
        const f: Open = form;
        if (tag === "input" || tag === "select" || tag === "textarea") {
          const name = (a.name ?? "").trim();
          const type = (a.type ?? (tag === "input" ? "text" : tag)).toLowerCase();
          if (!name || name.startsWith("_") || SKIP_TYPES.has(type) || isTrackingKey(normName(name)) || /_country$|^country_code$/.test(normName(name))) return;
          const raw: Raw = { name, tag, type, required: a.required !== undefined, value: (a.value ?? "").trim(), options: [], label: (a["data-label"] ?? a["aria-label"] ?? "").trim(), wrap: "", group: "", placeholder: (a.placeholder ?? "").trim(), id: a.id ?? "", score: points(a["data-asr-score"]), scores: {} };
          f.inputs.push(raw);
          if (label) label.inputs.push(raw);
          fieldsets.at(-1)?.inputs.push(raw);
          if (tag === "select") select = raw;
        }
        if (tag === "option" && select) option = { value: a.value ?? null, text: "", score: points(a["data-asr-score"]) };
      },
      ontext(text) {
        if (label) label.text += text;
        if (option) option.text += text;
        if (legend && fieldsets.length) fieldsets.at(-1)!.legend += text;
      },
      onclosetag(tag) {
        if (tag === "option" && option && select) {
          const v = clean(option.value ?? option.text);
          // A first option with no value is a prompt ("Choose…"), not a choice.
          if (v && option.value !== "") {
            select.options.push(v);
            if (option.score !== null) select.scores[v] = option.score;
          }
          option = null;
        }
        if (tag === "select") select = null;
        if (tag === "legend") legend = false;
        if (tag === "fieldset") {
          const fs = fieldsets.pop();
          if (fs) for (const r of fs.inputs) if (!r.group) r.group = clean(fs.legend);
        }
        if (tag === "label" && label) {
          const text = clean(label.text);
          if (label.for) labelsFor.set(label.for, text);
          for (const r of label.inputs) {
            // A label around a radio or checkbox names its choice; around any other input, the question.
            if (r.type === "radio" || r.type === "checkbox") {
              if (!r.value) r.value = text;
            } else if (!r.wrap) r.wrap = text;
          }
          label = null;
        }
        if (tag === "form" && form && depth === form.depth) {
          finish(form);
          form = null;
        }
        depth--;
      },
    },
    { decodeEntities: true, lowerCaseTags: true, lowerCaseAttributeNames: true },
  );
  parser.write(html);
  parser.end();
  if (form) finish(form);
  return forms;
}

/** data-asr-score="3": whole points from -1000 to 1000. */
function points(v: string | undefined): number | null {
  if (v === undefined || !/^\s*-?\d+\s*$/.test(v)) return null;
  const n = Number(v);
  return n >= -1000 && n <= 1000 ? n : null;
}

function kindOf(n: string, r: { tag: string; type: string }): FieldKind {
  if (r.type === "hidden") return "hidden";
  if (r.type === "email") return "email";
  if (r.type === "tel") return "phone";
  if (CONTACT[n]) return CONTACT[n]!;
  if (r.tag === "select") return "select";
  if (r.tag === "textarea") return "textarea";
  if (r.type === "radio") return "radio";
  if (r.type === "checkbox") return "checkboxes";
  if (r.type === "number" || r.type === "range") return "number";
  if (r.type === "date") return "date";
  return "text";
}

/** The form field spec for one detected input: its id is the input name, so the name always fills it. */
function specOf(i: DetectedInput): FormSpecField {
  const id = labelName(i.name).slice(0, 40) || undefined;
  const base: FormSpecField = { id, kind: i.kind, label: i.label.slice(0, 300), required: i.required };
  if (i.kind === "hidden") return { ...base, param: normName(i.name).slice(0, 60), required: false };
  if (i.kind === "select" || i.kind === "radio" || i.kind === "checkboxes") return { ...base, options: i.options.slice(0, 50).map((o) => o.slice(0, 200)) };
  return base;
}

/** Questions keep their answers on the contact in a custom field keyed by the input name. */
function withAnswerKeys(fields: FormField[], inputs: DetectedInput[]): FormField[] {
  const keyOf = new Map(inputs.map((i) => [labelName(i.name).slice(0, 40), labelName(i.name).slice(0, 60)]));
  return fields.map((f) => ((QUESTION_KINDS as readonly string[]).includes(f.kind) && f.kind !== "consent" && f.kind !== "signature" && f.kind !== "file" && !f.customFieldKey && keyOf.has(f.id) ? { ...f, customFieldKey: keyOf.get(f.id)! } : f));
}

function mapping(fields: FormField[], inputs: DetectedInput[]): FormSyncResult["fields"] {
  const form = { fields };
  return inputs.flatMap((i) => {
    const f = resolveHeadlessField(form as never, i.name);
    if (!f) return [];
    const contact = (["email", "phone", "full_name", "first_name", "last_name", "company"] as string[]).includes(f.kind) ? f.kind : f.customFieldKey ? `custom field ${f.customFieldKey}` : null;
    return [{ input: i.name, fieldId: f.id, kind: f.kind, label: f.label, contactField: contact }];
  });
}

/**
 * Creates or updates the forms of a custom page's HTML (see the top of this file). Returns the HTML to save (with new
 * forms' ids in place of "auto") and what happened to each form. Runs in a savepoint: a refused or failed form leaves
 * the page's own save untouched.
 */
export async function syncHtmlForms(tx: UserTx, subAccountId: string, html: string, opts: { pageTitle: string; /** The page's HTML before this save: its forms are reused for "auto" again. */ previousHtml?: string }): Promise<{ html: string; forms: FormSyncResult[] }> {
  if (!/data-asr-form/i.test(html)) return { html, forms: [] };
  const detected = detectHtmlForms(html);
  if (!detected.length) return { html, forms: [] };
  const results: FormSyncResult[] = [];
  let out = html;
  const scope = await scopeOf(tx, subAccountId);
  let autoIndex = 0;
  // Saving the page's first HTML again (data-asr-form="auto" where it now has a form's id) updates that form instead of
  // making another: the previous HTML's form with the same name, else the one in the same place.
  const previous = opts.previousHtml && /data-asr-form/i.test(opts.previousHtml) ? detectHtmlForms(opts.previousHtml) : [];
  const taken = new Set(detected.filter((d) => UUID.test(d.ref)).map((d) => d.ref.toLowerCase()));
  const reuse = async (d: DetectedForm, at: number) => {
    const free = (p: DetectedForm | undefined) => (p && UUID.test(p.ref) && !taken.has(p.ref.toLowerCase()) ? p.ref.toLowerCase() : null);
    const same = previous[at] && !(d.name && previous[at].name && previous[at].name !== d.name) ? previous[at] : undefined;
    const id = (d.name ? free(previous.find((p) => p.name === d.name)) : null) ?? free(same);
    if (!id || !(await getForm(tx, subAccountId, id))) return null;
    taken.add(id);
    return id;
  };
  for (const [at, d] of detected.entries()) {
    let ref = d.ref;
    let isAuto = ref.toLowerCase() === "auto";
    if (isAuto && previous.length) {
      const id = await reuse(d, at);
      if (id) {
        out = replaceAutoRef(out, autoIndex, id);
        ref = id;
        isAuto = false;
      }
    }
    const name = (d.name ?? `${opts.pageTitle} form${detected.length > 1 ? ` ${results.length + 1}` : ""}`).slice(0, 120);
    const result: FormSyncResult = { formId: null, name, created: false, updated: false, fields: [], warnings: [] };
    results.push(result);
    if (!isAuto && !UUID.test(ref)) {
      result.warnings.push(d.ref ? `data-asr-form="${d.ref.slice(0, 60)}" isn't a form id: use a form's id, or "auto" to make one from this HTML.` : `A form has data-asr-form with no value: write data-asr-form="auto" to make one from this HTML, or a form's id.`);
      continue;
    }
    if (!d.inputs.length) {
      result.warnings.push("The form has no named inputs.");
      continue;
    }
    try {
      await tx.transaction(async (sp) => {
        if (isAuto) {
          if (!scope) throw new UserFacingError("You can't add forms in this client account.");
          if (!d.inputs.some((i) => i.kind === "email" || i.kind === "phone")) throw new UserFacingError(`"${name}" needs an email or phone input (name="email" or name="phone"), so each lead becomes a contact. Not created.`);
          const defs = await listCustomFields(sp, subAccountId);
          const checked = checkNewFormSpec({ name, fields: d.inputs.map(specOf) }, defs);
          const fields = withAnswerKeys(checked.fields, d.inputs);
          const settings = await withScoreField(sp, scope, scoringFromHtml(checked.settings, fields, d, result.warnings), result.warnings);
          // Pages built in code pass the person on to the next page (contactLink: the asr_c link).
          const data = saveFormInput.parse({ name: checked.name, fields, settings: { ...(settings ?? checked.settings), contactLink: true } });
          const id = await createForm(sp, scope, data.name, { fields: data.fields, settings: data.settings });
          const saved = (await getForm(sp, subAccountId, id))!;
          result.formId = id;
          result.created = true;
          result.fields = mapping(saved.fields, d.inputs);
          out = replaceAutoRef(out, autoIndex, id);
        } else {
          const form = await getForm(sp, subAccountId, ref);
          if (!form) throw new UserFacingError(`There's no form with the id ${ref} in this account.`);
          result.formId = form.id;
          result.name = form.name;
          const missing = d.inputs.filter((i) => !resolveHeadlessField(form, i.name));
          const present = new Set(d.inputs.map((i) => resolveHeadlessField(form, i.name)?.id).filter(Boolean) as string[]);
          let fields = form.fields;
          let changed = false;
          if (missing.length) {
            const defs = await listCustomFields(sp, subAccountId);
            const taken = new Set(fields.map((f) => f.id));
            const added = withAnswerKeys(buildFormFields(missing.map(specOf).map((s) => (s.id && taken.has(s.id) ? { ...s, id: undefined } : s)), defs), missing);
            fields = [...fields, ...added];
            changed = true;
          }
          // Fields the HTML no longer asks can't stay required (no visitor could fill them).
          fields = fields.map((f) => {
            if (!f.required || present.has(f.id) || f.kind === "hidden" || f.kind === "heading" || f.kind === "page_break") return f;
            changed = true;
            result.warnings.push(`"${f.label}" isn't in the HTML, so it's no longer required.`);
            return { ...f, required: false };
          });
          let settings = scope ? await withScoreField(sp, scope, scoringFromHtml(form.settings, fields, d, result.warnings), result.warnings) : scoringFromHtml(form.settings, fields, d, result.warnings);
          if (!form.settings.contactLink) settings = { ...(settings ?? form.settings), contactLink: true };
          if (settings) changed = true;
          if (changed) {
            if (!fields.some((f) => f.kind === "email" || f.kind === "phone")) throw new UserFacingError(`"${form.name}" needs an email or phone input.`);
            await saveForm(sp, subAccountId, form.id, saveFormInput.parse({ name: form.name, fields, settings: settings ?? form.settings }));
            result.updated = true;
          }
          const now = changed ? (await getForm(sp, subAccountId, form.id))! : form;
          result.fields = mapping(now.fields, d.inputs);
        }
      });
    } catch (error) {
      const known = error instanceof UserFacingError || error instanceof ZodError || isDenied(error);
      result.warnings.push(
        error instanceof UserFacingError ? error.message : error instanceof ZodError ? `Not saved: ${error.issues.map((i) => i.message).join("; ")}` : isDenied(error) ? "Your role can't change forms here." : "The form couldn't be saved.",
      );
      if (!known) console.error("html form sync", error);
    }
    if (d.ref.toLowerCase() === "auto" && ref === d.ref && !result.created) autoIndex++;
  }
  return { html: out, forms: results };
}

/** The contact field a scored form made from HTML saves the total in. */
const SCORE_FIELD = { key: "score", label: "Score" };

/**
 * A scored form keeps the person's total on the contact (the "Score" number field, made when missing), so it can be
 * filtered on (score 5 or more) and used in automations; the outcome's label is a tag. Left as it is when the form
 * already saves the score elsewhere, or when the account has a "score" field that isn't a number.
 */
async function withScoreField(tx: UserTx, scope: { agencyId: string; subAccountId: string }, settings: FormSettings | null, warnings: string[]): Promise<FormSettings | null> {
  if (!settings?.scoring.enabled || settings.scoring.scoreFieldKey) return settings;
  const defs = await listCustomFields(tx, scope.subAccountId);
  let field = defs.find((f) => f.key === SCORE_FIELD.key) ?? defs.find((f) => f.label.toLowerCase() === SCORE_FIELD.label.toLowerCase());
  if (!field) {
    await tx.transaction((sp) => createCustomField(sp, scope, { label: SCORE_FIELD.label, type: "number" })).catch(() => null);
    field = (await listCustomFields(tx, scope.subAccountId)).find((f) => f.label.toLowerCase() === SCORE_FIELD.label.toLowerCase());
  }
  if (!field || field.type !== "number") {
    warnings.push(`The score isn't saved on the contact: the account's "${SCORE_FIELD.label}" field isn't a number field. Choose one in the form's Scoring settings.`);
    return settings;
  }
  return { ...settings, scoring: { ...settings.scoring, scoreFieldKey: field.key } };
}

/** The open ends of an outcome's range (the form's own limits). */
const OPEN_MIN = -100000;
const OPEN_MAX = 100000;

/**
 * Scoring written in the HTML (docs/CUSTOM-PAGES.md "Scores and outcomes"): points from data-asr-score on answers
 * (replacing those questions' points) and outcomes from the form's data-asr-outcomes JSON (replacing all outcomes).
 * Returns the new settings, or null when the HTML has no scoring or it's already the form's.
 */
function scoringFromHtml(current: FormSettings, fields: FormField[], d: DetectedForm, warnings: string[]): FormSettings | null {
  const points: Record<string, Record<string, number>> = {};
  for (const i of d.inputs) {
    if (!Object.keys(i.scores).length) continue;
    const f = resolveHeadlessField({ fields }, i.name);
    if (f) points[f.id] = i.scores;
  }
  let outcomes: ScoringOutcome[] | null = null;
  if (d.outcomes) {
    try {
      const raw = JSON.parse(d.outcomes) as unknown;
      if (!Array.isArray(raw)) throw new Error("not a list");
      // An outcome may give only min ("5 and up") or only max ("up to 4"): the other end is open.
      const bound = (v: unknown, open: number) => (v === undefined || v === null || v === "" ? open : typeof v === "string" && /^-?\d+$/.test(v.trim()) ? Number(v) : v);
      outcomes = raw.slice(0, 10).map((o: Record<string, unknown>) =>
        scoringOutcomeSchema.parse({ label: o.label, min: bound(o.min, OPEN_MIN), max: bound(o.max, OPEN_MAX), tags: o.tags ?? (typeof o.label === "string" && o.label.trim() ? [o.label.trim().slice(0, 50)] : []), message: o.message ?? "", redirectUrl: (o.redirect_url ?? o.redirectUrl ?? null) || null }),
      );
      for (const o of outcomes) {
        if (o.redirectUrl && !/^https:\/\//i.test(o.redirectUrl)) {
          warnings.push(`The "${o.label}" outcome's redirect_url must be a full https:// link (a page's live address), so it has none.`);
          o.redirectUrl = null;
        }
      }
    } catch (error) {
      const why = error instanceof ZodError ? ` (${error.issues.map((i) => `${i.path.join(".") || "outcome"}: ${i.message}`).join("; ")})` : "";
      warnings.push(`data-asr-outcomes isn't a list like [{"label":"Hot","min":8,"redirect_url":"https://…/book","tags":["hot"]},{"label":"Cold","max":7}]${why}, so the outcomes weren't changed.`);
      outcomes = null;
    }
  }
  if (!Object.keys(points).length && !outcomes) return null;
  const scoring = { ...current.scoring, enabled: true, points: { ...current.scoring.points, ...points }, ...(outcomes ? { outcomes } : {}) };
  if (JSON.stringify(scoring) === JSON.stringify(current.scoring)) return null;
  return { ...current, scoring };
}

const isDenied = (error: unknown) => (error as { cause?: { code?: string }; code?: string })?.cause?.code === "42501" || (error as { code?: string })?.code === "42501";

/** Replaces the n-th remaining data-asr-form="auto" (counting only the ones still "auto") with the new id. */
function replaceAutoRef(html: string, n: number, id: string): string {
  let seen = 0;
  return html.replace(/(data-asr-form\s*=\s*)(["'])\s*auto\s*\2/gi, (m, attr: string, q: string) => (seen++ === n ? `${attr}${q}${id}${q}` : m));
}

async function scopeOf(tx: UserTx, subAccountId: string) {
  const rows = await tx.execute<{ agency_id: string; uid: string | null }>(sql`select s.agency_id, (select auth.uid())::text as uid from public.sub_accounts s where s.id = ${subAccountId}::uuid`);
  const r = rows[0];
  return r?.uid ? { agencyId: r.agency_id, subAccountId, userId: r.uid } : null;
}
