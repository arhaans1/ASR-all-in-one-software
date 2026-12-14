import { z } from "zod";
import { ACCESS_SECTIONS, INTAKE_FILE_ACCEPTS, INTAKE_SECTIONS, INTAKE_UPLOADS, INTAKE_UPLOAD_KINDS, type IntakeField, type IntakeFileAccept, type IntakeSection, type IntakeUploadKind } from "./client-intake-form";

/**
 * The intake form builder (docs/ONBOARDING-REVAMP.md §9): each agency's own onboarding form. Browser-safe (the Client
 * delivery editor uses it). The stored form (agency_delivery.intake_form, null = the built-in INTAKE_SECTIONS) is an
 * ordered list of sections. The built-in sections and questions keep their keys, so the steps they tick, the logins they
 * seal, the payment hookup and the CAM inputs keep working: the agency can rename them, change their help and
 * placeholder, make them required or optional, reorder or remove them (except the few the form's logic needs, which
 * stay). Its own sections ("sec_<slug>") and questions ("f_<slug>") take the plain kinds below. The database checks the
 * same shape (app.intake_form_check); what a built-in question *does* always comes from the code.
 */

/** The kinds an agency's own questions can be. */
export const CUSTOM_FIELD_KINDS = ["text", "textarea", "email", "tel", "url", "select", "multiselect", "checkbox", "table", "file"] as const;
export type CustomFieldKind = (typeof CUSTOM_FIELD_KINDS)[number];
export const INTAKE_FIELD_KIND_LABELS: Record<CustomFieldKind, string> = {
  text: "Short answer",
  textarea: "Long answer",
  email: "Email",
  tel: "Phone",
  url: "Link",
  select: "One choice",
  multiselect: "Several choices",
  checkbox: "Tick box",
  table: "Rows (table)",
  file: "File upload",
};
/** How many files a file question takes at most. */
export const INTAKE_MAX_FILES = 20;
/** The kinds a condition can look at: a question above in the same section. */
export const CONDITION_SOURCE_KINDS = ["select", "multiselect", "checkbox"] as const;

/** Built-in questions the form's logic needs: they stay while their section is in the form (rename them freely). */
export const LOCKED_INTAKE_FIELDS: Record<string, readonly string[]> = {
  domain: ["access", "loginId", "password"],
  payment: ["provider", "keyId", "keySecret", "loginId", "password"],
  meta: ["partnerAccess"],
  offer: ["hasPaidProgramme"],
};

/** One question as stored. Built-in questions store only what the agency can change (and their kind, for the database's checks). */
export type StoredIntakeField = {
  key: string;
  label: string;
  kind: string;
  help?: string;
  placeholder?: string;
  counted: boolean;
  options?: { value: string; label: string }[];
  columns?: { key: string; label: string }[];
  maxRows?: number;
  /** File questions: what they take and how many. */
  accept?: IntakeFileAccept;
  maxFiles?: number;
  /** The agency's own questions: shown only when a choice or tick box above in the same section has one of these values ("true" / "false" for a tick box). */
  showIf?: { field: string; equals: string[] };
};
export type StoredIntakeSection = { key: string; title: string; description?: string; fields: StoredIntakeField[] };

const BUILTIN = new Map(INTAKE_SECTIONS.map((s) => [s.key, s]));
export const isBuiltinIntakeSection = (key: string) => BUILTIN.has(key);
export const builtinIntakeField = (sectionKey: string, fieldKey: string): IntakeField | undefined => BUILTIN.get(sectionKey)?.fields.find((f) => f.key === fieldKey);
export const isLockedIntakeField = (sectionKey: string, fieldKey: string) => LOCKED_INTAKE_FIELDS[sectionKey]?.includes(fieldKey) ?? false;

const slug = (s: string, max = 32) =>
  s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, max);

function freshKey(prefix: string, name: string, taken: readonly string[]): string {
  const base = `${prefix}${slug(name) || "item"}`;
  let key = base;
  for (let n = 2; taken.includes(key); n++) key = `${base}_${n}`;
  return key;
}

const text = (max: number, message?: string) => z.string().trim().max(max, message);
const optionInput = z.union([z.string(), z.object({ value: z.string().trim().max(60).optional(), label: z.string() })]);
const fieldInput = z.object({
  key: z.string().trim().max(60).optional(),
  label: z.string().trim().min(1, "Every question needs a label").max(300, "Question labels can be up to 300 characters"),
  kind: z.string().trim().optional(),
  help: text(500, "Help can be up to 500 characters").nullish(),
  placeholder: text(500, "Examples can be up to 500 characters").nullish(),
  counted: z.boolean().optional(),
  required: z.boolean().optional(),
  options: z.array(optionInput).max(50, "Up to 50 choices").nullish(),
  columns: z.array(z.union([z.string(), z.object({ key: z.string().trim().max(60).optional(), label: z.string() })])).max(10, "Up to 10 columns").nullish(),
  maxRows: z.number().int().min(1).max(50, "Up to 50 rows").nullish(),
  accept: z.enum(INTAKE_FILE_ACCEPTS, { message: "A file question takes images, media, documents or any" }).nullish(),
  maxFiles: z.number().int().min(1, "A file question takes at least 1 file").max(INTAKE_MAX_FILES, `Up to ${INTAKE_MAX_FILES} files`).nullish(),
  /** Show it only when the question above (`field`: its key or its label) has one of these answers (choices by value or label; a tick box: true or false). */
  showIf: z
    .object({ field: z.string().trim().min(1).max(300), equals: z.array(z.union([z.string().trim().max(200), z.boolean()])).max(50) })
    .nullish(),
});
const sectionInput = z.object({
  key: z.string().trim().max(60).optional(),
  title: z.string().trim().min(1, "Every section needs a title").max(120, "Section titles can be up to 120 characters"),
  description: text(500, "Section descriptions can be up to 500 characters").nullish(),
  fields: z.array(fieldInput).max(60, "Up to 60 questions in a section").default([]),
});
export const intakeFormInput = z.array(sectionInput).max(30, "Up to 30 sections");
export type IntakeFormInput = z.input<typeof intakeFormInput>;

/**
 * Cleans a form from the editor or MCP into what's stored: built-in sections and questions keep their keys (each once),
 * the agency's own get sec_ / f_ keys (kept when valid, else made from the title or label), choices get values, and
 * the questions the form's logic needs are put back if they were left out of a built-in section.
 */
export function cleanIntakeForm(input: unknown): StoredIntakeSection[] {
  const parsed = intakeFormInput.safeParse(input);
  if (!parsed.success) throw new Error(parsed.error.issues[0]?.message ?? "Check the onboarding form.");
  const out: StoredIntakeSection[] = [];
  for (const s of parsed.data) {
    const builtin = s.key && BUILTIN.has(s.key) ? BUILTIN.get(s.key)! : null;
    if (builtin && out.some((x) => x.key === builtin.key)) throw new Error(`"${builtin.title}" can be in the form once.`);
    const key = builtin ? builtin.key : s.key && /^sec_[a-z0-9_]{1,40}$/.test(s.key) && !out.some((x) => x.key === s.key) ? s.key : freshKey("sec_", s.title, out.map((x) => x.key));
    const fields: StoredIntakeField[] = [];
    for (const f of s.fields) {
      const counted = f.required ?? f.counted ?? false;
      const extra = { ...(f.help ? { help: f.help } : {}), ...(f.placeholder ? { placeholder: f.placeholder } : {}) };
      const known = builtin && f.key ? builtin.fields.find((b) => b.key === f.key) : undefined;
      if (known) {
        if (fields.some((x) => x.key === known.key)) throw new Error(`"${known.label}" can be in a section once.`);
        fields.push({ key: known.key, label: f.label, kind: known.kind, counted, ...extra });
        continue;
      }
      const kind = f.kind as CustomFieldKind;
      if (!(CUSTOM_FIELD_KINDS as readonly string[]).includes(kind)) throw new Error(`"${f.label}": choose what kind of answer it takes.`);
      const taken = fields.map((x) => x.key);
      const fieldKey = f.key && /^f_[a-z0-9_]{1,40}$/.test(f.key) && !taken.includes(f.key) ? f.key : freshKey("f_", f.label, taken);
      const field: StoredIntakeField = { key: fieldKey, label: f.label, kind, counted, ...extra };
      if (kind === "select" || kind === "multiselect") {
        const options: { value: string; label: string }[] = [];
        for (const o of f.options ?? []) {
          const label = (typeof o === "string" ? o : o.label).trim().slice(0, 200);
          if (!label) continue;
          const wanted = typeof o === "string" ? "" : (o.value ?? "");
          const value = /^[a-z0-9_]{1,60}$/.test(wanted) && !options.some((x) => x.value === wanted) ? wanted : freshKey("", label, options.map((x) => x.value)).slice(0, 60);
          options.push({ value, label });
        }
        if (!options.length) throw new Error(`"${f.label}" needs at least one choice.`);
        field.options = options;
      }
      if (kind === "table") {
        const columns: { key: string; label: string }[] = [];
        for (const c of f.columns ?? []) {
          const label = (typeof c === "string" ? c : c.label).trim().slice(0, 120);
          if (!label) continue;
          const wanted = typeof c === "string" ? "" : (c.key ?? "");
          columns.push({ key: /^[a-z0-9_]{1,40}$/.test(wanted) && !columns.some((x) => x.key === wanted) ? wanted : freshKey("", label, columns.map((x) => x.key)).slice(0, 40), label });
        }
        if (!columns.length) throw new Error(`"${f.label}" needs at least one column.`);
        field.columns = columns;
        field.maxRows = f.maxRows ?? 10;
      }
      if (kind === "file") {
        field.accept = f.accept ?? "any";
        field.maxFiles = f.maxFiles ?? 5;
      }
      if (f.showIf) field.showIf = cleanCondition(f.label, f.showIf, fields, builtin);
      fields.push(field);
    }
    if (builtin) {
      for (const k of LOCKED_INTAKE_FIELDS[builtin.key] ?? []) {
        if (fields.some((x) => x.key === k)) continue;
        const b = builtin.fields.find((x) => x.key === k)!;
        fields.push(toStoredField(b));
      }
    }
    out.push({ key, title: s.title, ...(s.description ? { description: s.description } : {}), fields });
  }
  return out;
}

/** The choices of a question already in the section (a built-in one's come from the code). */
function choicesOf(field: StoredIntakeField, builtin: IntakeSection | null): { value: string; label: string }[] {
  if (field.options) return field.options;
  const b = builtin?.fields.find((x) => x.key === field.key);
  return b && (b.kind === "select" || b.kind === "multiselect") ? b.options : [];
}

/**
 * A condition on one of the agency's own questions: the question it looks at (by key or label) must be a choice or tick
 * box above it in the same section; answers are matched to that question's choices by value or label.
 */
function cleanCondition(label: string, cond: { field: string; equals: (string | boolean)[] }, above: readonly StoredIntakeField[], builtin: IntakeSection | null): { field: string; equals: string[] } {
  const wanted = cond.field.trim();
  const src = above.find((x) => x.key === wanted) ?? above.find((x) => x.label.trim().toLowerCase() === wanted.toLowerCase());
  if (!src || !(CONDITION_SOURCE_KINDS as readonly string[]).includes(src.kind)) throw new Error(`"${label}" can only depend on a choice or tick-box question above it in the same section.`);
  if (!cond.equals.length) throw new Error(`"${label}": choose which answers of "${src.label}" show it.`);
  const equals = new Set<string>();
  if (src.kind === "checkbox") {
    for (const e of cond.equals) {
      const v = typeof e === "boolean" ? e : ["true", "yes", "ticked"].includes(e.toLowerCase()) ? true : ["false", "no", "not ticked", ""].includes(e.toLowerCase()) ? false : null;
      if (v === null) throw new Error(`"${label}": "${String(e)}" isn't an answer of a tick box (use ticked or not ticked).`);
      if (v) equals.add("true");
      else {
        equals.add("false");
        equals.add("");
      }
    }
  } else {
    const options = choicesOf(src, builtin);
    for (const e of cond.equals) {
      const x = String(e).trim();
      const o = options.find((c) => c.value === x) ?? options.find((c) => c.label.trim().toLowerCase() === x.toLowerCase());
      if (!o) throw new Error(`"${label}": "${x}" isn't one of the choices of "${src.label}".`);
      equals.add(o.value);
    }
  }
  return { field: src.key, equals: [...equals] };
}

function toStoredField(f: IntakeField): StoredIntakeField {
  return {
    key: f.key,
    label: f.label,
    kind: f.kind,
    counted: Boolean(f.counted),
    ...(f.help ? { help: f.help } : {}),
    ...(f.placeholder ? { placeholder: f.placeholder } : {}),
    ...(f.kind === "multiselect" || (f.kind === "select" && f.key.startsWith("f_")) ? { options: f.options } : {}),
    ...(f.kind === "table" && f.key.startsWith("f_") ? { columns: f.columns.map((c) => ({ key: c.key, label: c.label })), maxRows: f.maxRows } : {}),
    ...(f.kind === "file" ? { accept: f.accept, maxFiles: f.maxFiles } : {}),
    ...(f.showIf && f.key.startsWith("f_") ? { showIf: f.showIf } : {}),
  };
}

/** A form in the stored shape (what the editor and MCP read): the built-in form when the agency hasn't changed it. */
export function toStoredIntakeForm(sections: readonly IntakeSection[]): StoredIntakeSection[] {
  return sections.map((s) => ({ key: s.key, title: s.title, ...(s.description ? { description: s.description } : {}), fields: s.fields.map(toStoredField) }));
}

const str = (v: unknown, max: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : undefined);

function customField(f: Record<string, unknown>): IntakeField | null {
  const key = typeof f.key === "string" && /^f_[a-z0-9_]{1,40}$/.test(f.key) ? f.key : null;
  const label = str(f.label, 300);
  const kind = f.kind as CustomFieldKind;
  if (!key || !label || !(CUSTOM_FIELD_KINDS as readonly string[]).includes(kind)) return null;
  const cond = f.showIf as { field?: unknown; equals?: unknown } | undefined;
  const showIf =
    cond && typeof cond.field === "string" && Array.isArray(cond.equals) && cond.equals.length && cond.equals.every((e) => typeof e === "string")
      ? { showIf: { field: cond.field, equals: (cond.equals as string[]).slice(0, 50) } }
      : {};
  const base = { key, label, counted: f.counted === true, ...(str(f.help, 500) ? { help: str(f.help, 500) } : {}), ...(str(f.placeholder, 500) ? { placeholder: str(f.placeholder, 500) } : {}), ...showIf };
  if (kind === "file") {
    const accept = (INTAKE_FILE_ACCEPTS as readonly unknown[]).includes(f.accept) ? (f.accept as IntakeFileAccept) : "any";
    const maxFiles = typeof f.maxFiles === "number" && Number.isInteger(f.maxFiles) && f.maxFiles >= 1 && f.maxFiles <= INTAKE_MAX_FILES ? f.maxFiles : 5;
    return { ...base, kind, accept, maxFiles };
  }
  if (kind === "select" || kind === "multiselect") {
    const options = (Array.isArray(f.options) ? f.options : []).flatMap((o: unknown) => {
      const x = o as { value?: unknown; label?: unknown };
      return typeof x?.value === "string" && /^[a-z0-9_]{1,60}$/.test(x.value) && str(x.label, 200) ? [{ value: x.value, label: str(x.label, 200)! }] : [];
    });
    if (!options.length) return null;
    return { ...base, kind, options };
  }
  if (kind === "table") {
    const columns = (Array.isArray(f.columns) ? f.columns : []).flatMap((c: unknown) => {
      const x = c as { key?: unknown; label?: unknown };
      return typeof x?.key === "string" && /^[a-z0-9_]{1,40}$/.test(x.key) && str(x.label, 120) ? [{ key: x.key, label: str(x.label, 120)! }] : [];
    });
    if (!columns.length) return null;
    const maxRows = typeof f.maxRows === "number" && Number.isInteger(f.maxRows) && f.maxRows >= 1 && f.maxRows <= 50 ? f.maxRows : 10;
    return { ...base, kind, columns, maxRows };
  }
  return { ...base, kind } as IntakeField;
}

/**
 * The form an account's client fills in, from the stored value (null or anything unusable: the built-in form).
 * Built-in questions take their kind, choices, conditions and examples from the code and the agency's label, help,
 * placeholder and required; anything malformed is skipped rather than breaking the form.
 */
export function resolveIntakeForm(stored: unknown): IntakeSection[] {
  if (!Array.isArray(stored)) return INTAKE_SECTIONS;
  const out: IntakeSection[] = [];
  for (const raw of stored.slice(0, 30)) {
    const s = raw as { key?: unknown; title?: unknown; description?: unknown; fields?: unknown };
    if (!s || typeof s.key !== "string" || out.some((x) => x.key === s.key)) continue;
    const builtin = BUILTIN.get(s.key);
    if (!builtin && !/^sec_[a-z0-9_]{1,40}$/.test(s.key)) continue;
    const title = str(s.title, 120) ?? builtin?.title;
    if (!title) continue;
    const fields: IntakeField[] = [];
    for (const rf of Array.isArray(s.fields) ? s.fields.slice(0, 60) : []) {
      const f = rf as Record<string, unknown>;
      if (!f || typeof f.key !== "string" || fields.some((x) => x.key === f.key)) continue;
      const b = builtin?.fields.find((x) => x.key === f.key);
      if (b) {
        const { help: _h, placeholder: _p, ...rest } = b;
        void _h;
        void _p;
        const help = str(f.help, 500);
        const placeholder = str(f.placeholder, 500);
        fields.push({ ...rest, label: str(f.label, 300) ?? b.label, counted: f.counted === true, ...(help ? { help } : {}), ...(placeholder ? { placeholder } : {}) } as IntakeField);
        continue;
      }
      if (builtin && !f.key.startsWith("f_")) continue;
      const c = customField(f);
      if (c) fields.push(c);
    }
    if (builtin) for (const k of LOCKED_INTAKE_FIELDS[builtin.key] ?? []) if (!fields.some((x) => x.key === k)) fields.push(builtin.fields.find((x) => x.key === k)!);
    const description = str(s.description, 500);
    out.push({ key: s.key, title, ...(description ? { description } : {}), ...(builtin?.showIf ? { showIf: builtin.showIf } : {}), fields });
  }
  return out;
}

/** The onboarding step kind that asks for each access section and each upload. */
const ACCESS_STEP: Record<(typeof ACCESS_SECTIONS)[number], string> = { domain: "domain", payment: "payment", meta: "meta" };
const UPLOAD_STEP: Record<IntakeUploadKind, string> = { logo: "logo", photo: "photos", testimonial: "testimonials" };

/**
 * What the account's client is asked, given the agency's onboarding steps: the domain, payment and Meta sections only
 * when their step is in the checklist, and the uploads whose step is. (Removing the step removes its part of the form.)
 */
export function formForSteps(form: readonly IntakeSection[], steps: readonly { kind: string }[]): { sections: IntakeSection[]; uploads: IntakeUploadKind[] } {
  const kinds = new Set(steps.map((s) => s.kind));
  return {
    sections: form.filter((s) => !(s.key in ACCESS_STEP) || kinds.has(ACCESS_STEP[s.key as keyof typeof ACCESS_STEP])),
    uploads: INTAKE_UPLOAD_KINDS.filter((k) => kinds.has(UPLOAD_STEP[k])),
  };
}

/** The upload boxes' titles, for the editor's note about the Files step. */
export const UPLOAD_TITLES = Object.fromEntries(INTAKE_UPLOAD_KINDS.map((k) => [k, INTAKE_UPLOADS[k].title])) as Record<IntakeUploadKind, string>;
