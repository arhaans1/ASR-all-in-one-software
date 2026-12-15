// Filling a form's questions in from its link (docs/FORMS.md "Fill in from the link"), like GoHighLevel's query-string
// prefill: /f/<id>?first_name=Asha&email=asha@example.com opens with those answers already typed, so an email or
// WhatsApp message can send each contact a form with their own details in it ({{contact.email}} in the link). No zod
// here (public forms load this), only types from form-schema.
import type { FieldKind, FormField } from "./form-schema";
import type { FormValues } from "./form-steps";

/** The custom field definitions a public form carries (key, type and choices). */
export type PrefillDef = { key: string; type: string; options: string[] };

/** The contact's own fields: the link parameter (first one) and the other names it also takes. */
const CONTACT_PARAMS: Partial<Record<FieldKind, readonly string[]>> = {
  first_name: ["first_name", "firstname", "first"],
  last_name: ["last_name", "lastname", "last"],
  full_name: ["name", "full_name", "fullname"],
  email: ["email"],
  phone: ["phone", "mobile", "whatsapp"],
  company: ["company_name", "company"],
};

/** The merge tag that fills each contact field in a message ({{contact.<tag>}}). */
const CONTACT_TAGS: Partial<Record<FieldKind, string>> = {
  first_name: "first_name",
  last_name: "last_name",
  full_name: "name",
  email: "email",
  phone: "phone",
  company: "company_name",
};

/** How a contact custom field shows, by its type (as the public form draws it). */
const CUSTOM_KINDS: Record<string, string> = {
  textarea: "textarea",
  list: "textarea",
  select: "select",
  multi_select: "checkboxes",
  radio: "radio",
  checkbox: "consent",
  number: "number",
  monetary: "number",
  date: "date",
  time: "time",
  datetime: "datetime",
  email: "email",
  phone: "phone",
};

/** Kinds a link can fill in. Consent, signatures, files, hidden fields (they have their own parameter) and text blocks can't. */
const FILLABLE = new Set(["first_name", "last_name", "full_name", "email", "phone", "company", "text", "textarea", "select", "radio", "checkboxes", "date", "time", "datetime", "number", "rating"]);

const MAX_TEXT = 500;
const MAX_LONG = 2000;

/** What the field shows as (a contact custom field as its type) and its choices. */
function shape(f: FormField, defs: PrefillDef[]): { kind: string; options: string[] } {
  if (f.kind !== "custom") return { kind: f.kind, options: f.options };
  const def = defs.find((d) => d.key === f.customFieldKey);
  return { kind: CUSTOM_KINDS[def?.type ?? "text"] ?? "text", options: def?.options ?? [] };
}

const KEY = /^[a-z][a-z0-9_]{0,79}$/;

/**
 * The link parameter that fills a field in, or null when a link can't fill it: the contact's own fields by name
 * (first_name, last_name, name, email, phone, company_name), contact custom fields and questions saved on the contact
 * by their field key, other questions by their id.
 */
export function prefillParam(f: FormField, defs: PrefillDef[] = []): string | null {
  const { kind } = shape(f, defs);
  if (!FILLABLE.has(kind)) return null;
  const contact = CONTACT_PARAMS[f.kind];
  if (contact) return contact[0]!;
  if (f.customFieldKey && KEY.test(f.customFieldKey)) return f.customFieldKey;
  return /^[A-Za-z0-9_-]{1,40}$/.test(f.id) ? f.id : null;
}

/**
 * The merge tag that puts the contact's own value in a link for this field ({{contact.email}}, {{contact.budget}}),
 * or null when the contact has no value for it (questions that aren't saved on the contact).
 */
export function prefillMergeTag(f: FormField, defs: PrefillDef[] = []): string | null {
  if (!prefillParam(f, defs)) return null;
  const tag = CONTACT_TAGS[f.kind];
  if (tag) return `{{contact.${tag}}}`;
  if (f.customFieldKey && KEY.test(f.customFieldKey)) return `{{contact.${f.customFieldKey}}}`;
  return null;
}

/** Every link parameter that can fill a field in (its own, the other names of a contact field, and first_name /
 * last_name for a full-name field). Empty when a link can't fill it. */
export function prefillAliases(f: FormField, defs: PrefillDef[] = []): string[] {
  const param = prefillParam(f, defs);
  if (!param) return [];
  const names = [...(CONTACT_PARAMS[f.kind] ?? [param])];
  if (f.kind === "full_name") names.push(...CONTACT_PARAMS.first_name!, ...CONTACT_PARAMS.last_name!);
  return names;
}

/** The first non-empty value among a field's parameter names. */
function first(params: URLSearchParams, names: readonly string[]): string | null {
  for (const n of names) {
    const v = params.get(n);
    if (v != null && v.trim() !== "") return v;
  }
  return null;
}

/** A choice as written in the form (matched without case and outer spaces), or null. */
const pick = (options: string[], v: string) => {
  const want = v.trim().toLowerCase();
  return options.find((o) => o.trim().toLowerCase() === want) ?? null;
};

/**
 * A value from a link for one kind of field, or null to leave the field empty. Merge tags aren't URL-encoded when a
 * message is sent, so a "+" in an email or before a phone number's country code arrives as a space: put back here.
 */
function clean(kind: string, raw: string, options: string[], all: string[]): string | string[] | null {
  const v = raw.trim();
  switch (kind) {
    case "email": {
      const e = raw.trim().replace(/ /g, "+");
      return /^[^\s@]{1,64}@[^\s@]{1,255}$/.test(e) && e.length <= 254 ? e : null;
    }
    case "phone": {
      const digits = raw.replace(/\D/g, "");
      if (digits.length < 6 || digits.length > 15) return null;
      return /^\s*(\+|\s|00)/.test(raw) ? `+${digits.replace(/^00/, "")}` : v.replace(/[^\d\s()-]/g, "").trim();
    }
    case "select":
    case "radio":
    case "rating":
      return pick(options, v);
    case "checkboxes": {
      const picked = [...new Set(all.flatMap((a) => a.split(",")).map((a) => pick(options, a)).filter((o): o is string => !!o))];
      return picked.length ? picked : null;
    }
    case "date":
      return /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) ? v : null;
    case "time":
      return /^([01]\d|2[0-3]):[0-5]\d$/.test(v) ? v : null;
    case "datetime":
      return /^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d$/.test(v) ? v : null;
    case "number":
      return v.length <= 30 && /^-?\d+(\.\d+)?$/.test(v.replace(/,/g, "")) ? v.replace(/,/g, "") : null;
    case "textarea":
      return v.slice(0, MAX_LONG) || null;
    default:
      return v.slice(0, MAX_TEXT) || null;
  }
}

/**
 * Answers a link fills in, by field id. Only values that fit the field are taken (a choice must be one of its choices,
 * a date YYYY-MM-DD, a number a number); the rest stay empty. A full-name field takes name=, else first_name= and
 * last_name= together. Hidden fields aren't filled here (they keep their own parameter).
 */
export function prefillFromParams(fields: FormField[], params: URLSearchParams, defs: PrefillDef[] = []): FormValues {
  const out: FormValues = {};
  for (const f of fields) {
    const param = prefillParam(f, defs);
    if (!param) continue;
    const { kind } = shape(f, defs);
    const names = CONTACT_PARAMS[f.kind] ?? [param];
    let raw = first(params, names);
    if (raw == null && f.kind === "full_name") {
      const parts = [first(params, CONTACT_PARAMS.first_name!), first(params, CONTACT_PARAMS.last_name!)].filter((p): p is string => !!p?.trim());
      raw = parts.length ? parts.map((p) => p.trim()).join(" ") : null;
    }
    if (raw == null) continue;
    const value = clean(kind === "custom" ? "text" : kind, raw, shape(f, defs).options, params.getAll(param));
    if (value != null) out[f.id] = value;
  }
  return out;
}

/**
 * A form link that fills each field in with the contact's own details when sent in an email, WhatsApp message or
 * automation (?first_name={{contact.first_name}}&email={{contact.email}}…). Fields the contact has no value for
 * (questions not saved on the contact) are left out. Null when no field can be filled from the contact.
 */
export function prefillLink(url: string, fields: FormField[], defs: PrefillDef[] = []): string | null {
  const parts: string[] = [];
  const seen = new Set<string>();
  for (const f of fields) {
    const param = prefillParam(f, defs);
    const tag = prefillMergeTag(f, defs);
    if (!param || !tag || seen.has(param)) continue;
    seen.add(param);
    parts.push(`${param}=${tag}`);
  }
  if (!parts.length) return null;
  return `${url}${url.includes("?") ? "&" : "?"}${parts.join("&")}`;
}

/**
 * The link parameters of the page a form is shown on. A form in a pop-up or embed (forms.js) is in a frame whose own
 * address is the same for every visitor (edge cache); the page around it comes in #asr_trk as event_source_url, and
 * its parameters count first. Anything that isn't a parseable address is ignored.
 */
export function pageParams(location: { search: string; hash: string }): URLSearchParams {
  const own = new URLSearchParams(location.search);
  const m = /[#&]asr_trk=([A-Za-z0-9_-]+)/.exec(location.hash || "");
  if (!m) return own;
  try {
    const bin = atob(m[1]!.replace(/-/g, "+").replace(/_/g, "/"));
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    const t = JSON.parse(new TextDecoder().decode(bytes)) as { event_source_url?: unknown };
    if (typeof t?.event_source_url !== "string" || !/^https?:\/\//.test(t.event_source_url)) return own;
    const parent = new URL(t.event_source_url).searchParams;
    for (const [k, v] of own) if (!parent.has(k)) parent.append(k, v);
    return parent;
  } catch {
    return own;
  }
}
