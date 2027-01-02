import type { EmailBrand } from "./auth-emails";
import { withContactLink } from "./contact-links";
import { formSkipsBooking } from "./booking-step";
import { countryFromTimeZone, DEFAULT_COUNTRY, isCountryCode, normalizePhone, type CountryCode } from "./phone";
import { formSubmissions, forms, type UserTx } from "@asr/db";
import { and, desc, eq, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { mapFormAnswerFields } from "./custom-field-groups";
import { answerToCustomValue, parseCustomValues, type CustomFieldDef, type StoredCustomValue } from "./custom-fields";
import { isPermissionDenied, UserFacingError } from "./errors";
import {
  ANSWER_FIELD_TYPES,
  DEFAULT_AI_CHECK,
  DEFAULT_CONFIRMATION,
  DEFAULT_FIELDS,
  DEFAULT_FORM_SETTINGS,
  NEW_FORM_SETTINGS,
  formFieldSchema,
  formSettingsSchema,
  formSteps,
  JUMP_KINDS,
  isRatingScale,
  MAX_AI_FIXES,
  JUMP_TO_END,
  fillScore,
  fillScoreUrl,
  isDisqualified,
  surveyOutcome,
  surveyScore,
  visibleFields,
  type FormField,
  type FormSettings,
  type FormValues,
} from "./form-schema";
import { checkEmailTypo, checkLeadPhone, parseEmail } from "./lead-check";
import { checkLeadEmail, getPhoneOtpHook, type MailboxChecker, type PhoneChecker, type ResolveMx } from "./lead-check-server";
import { safeHref } from "./page-schema";
import { answerText, signaturePath } from "./form-signature";
import { formAnswerFiles, formFileMaxBytes, formFileMaxCount, formFileTypes, type FormFileAnswer } from "./form-file";
import { finishFormUploads, storedFormFilePath, verifyFormUploadToken, type FormFileStore, type FormUpload } from "./form-files";
import { cleanPageUrl, cleanTracking, fillFromBrowser, sanitizeIncoming, type TrackingValues } from "./tracking";
import { isTrackingKey } from "./tracking-fields";
import { deliverMessage } from "./conversations";
import { accountMergeDetails, accountTimeZones, locationMergeFields, type AccountMergeDetails } from "./custom-values";
import { renderTemplate } from "./merge-fields";
import { descNullsLast } from "./sql-order";

const nameInput = z.string().trim().min(1, "Give the form a name").max(120);

export async function listForms(tx: UserTx, subAccountId: string) {
  return tx
    .select({
      id: forms.id,
      name: forms.name,
      status: forms.status,
      updatedAt: forms.updatedAt,
      submissions: sql<number>`subs.submissions`,
      lastSubmissionAt: sql<Date | null>`subs.last_at`,
    })
    .from(forms)
    // Count and latest submission in one pass (each submission is checked by RLS once, not twice).
    .leftJoin(sql`lateral (select count(*)::int as submissions, max(s.created_at) as last_at from ${formSubmissions} s where s.form_id = forms.id) subs`, sql`true`)
    .where(eq(forms.subAccountId, subAccountId))
    .orderBy(desc(forms.updatedAt));
}

export type FormRecord = { id: string; name: string; status: string; fields: FormField[]; settings: FormSettings; updatedAt: Date };

function toRecord(row: typeof forms.$inferSelect): FormRecord {
  return {
    id: row.id,
    name: row.name,
    status: row.status,
    fields: z.array(formFieldSchema).catch([]).parse(row.fields),
    settings: formSettingsSchema.catch(DEFAULT_FORM_SETTINGS).parse({ ...DEFAULT_FORM_SETTINGS, ...row.settings }),
    updatedAt: row.updatedAt,
  };
}

export async function getForm(tx: UserTx, subAccountId: string, formId: string): Promise<FormRecord | null> {
  const [row] = await tx
    .select()
    .from(forms)
    .where(and(eq(forms.subAccountId, subAccountId), eq(forms.id, formId)));
  return row ? toRecord(row) : null;
}

export async function createForm(
  tx: UserTx,
  scope: { agencyId: string; subAccountId: string; userId: string },
  name: string,
  initial: { fields?: FormField[]; settings?: Partial<FormSettings>; status?: "active" | "paused" } = {},
) {
  try {
    const settings = { ...NEW_FORM_SETTINGS, ...initial.settings };
    const fields = initial.fields ?? DEFAULT_FIELDS;
    const [row] = await tx
      .insert(forms)
      .values({
        agencyId: scope.agencyId,
        subAccountId: scope.subAccountId,
        name: nameInput.parse(name),
        fields,
        settings,
        ...(initial.status ? { status: initial.status } : {}),
        createdBy: scope.userId,
      })
      .returning({ id: forms.id });
    // A form made with questions (templates) gets its answer fields now.
    const mapped = await mapFormAnswerFields(tx, row!.id, fields, settings);
    if (mapped !== fields) await tx.update(forms).set({ fields: mapped }).where(eq(forms.id, row!.id));
    return row!.id;
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("You don't have access to forms here.");
    throw error;
  }
}

export const saveFormInput = z
  .object({ name: nameInput, fields: z.array(formFieldSchema).max(60), settings: formSettingsSchema })
  .superRefine((v, ctx) => {
    const ids = new Set<string>();
    v.fields.forEach((f, i) => {
      if (ids.has(f.id)) ctx.addIssue({ code: "custom", message: "Two fields have the same id", path: ["fields", i] });
      if (f.kind !== "heading" && f.kind !== "page_break" && !f.label) ctx.addIssue({ code: "custom", message: `Field ${i + 1} needs a label`, path: ["fields", i] });
      if (f.kind === "custom" && !f.customFieldKey) ctx.addIssue({ code: "custom", message: `Choose which custom field "${f.label}" fills`, path: ["fields", i] });
      if (f.kind === "rating" && !isRatingScale(f.options)) ctx.addIssue({ code: "custom", message: `"${f.label}": pick a rating scale (1 to 5 stars, or 0 to 10)`, path: ["fields", i] });
      if (["select", "radio", "checkboxes"].includes(f.kind) && f.options.length === 0) ctx.addIssue({ code: "custom", message: `"${f.label}" needs at least one choice`, path: ["fields", i] });
      if (f.showIf && !ids.has(f.showIf.fieldId)) ctx.addIssue({ code: "custom", message: `"${f.label}" can only depend on a field above it`, path: ["fields", i] });
      for (const j of f.jumps ?? []) {
        const later = v.fields.slice(i + 1).some((x) => x.kind === "page_break" && x.id === j.to);
        if (!JUMP_KINDS.includes(f.kind)) ctx.addIssue({ code: "custom", message: `"${f.label}": only dropdown, single-choice and rating questions can jump to a step`, path: ["fields", i] });
        else if (!f.options.includes(j.equals)) ctx.addIssue({ code: "custom", message: `"${f.label}": a jump uses the answer "${j.equals}", which isn't one of its choices`, path: ["fields", i] });
        else if (j.to !== JUMP_TO_END && !later) ctx.addIssue({ code: "custom", message: `"${f.label}": a jump must go to a step further down the form`, path: ["fields", i] });
      }
      ids.add(f.id);
    });
    v.settings.disqualify.rules.forEach((r, i) => {
      if (!ids.has(r.fieldId)) ctx.addIssue({ code: "custom", message: "A disqualify rule uses a field that no longer exists", path: ["settings", "disqualify", "rules", i] });
      else if (!r.equals) ctx.addIssue({ code: "custom", message: "Choose the answer that disqualifies", path: ["settings", "disqualify", "rules", i] });
    });
    if (v.settings.disqualify.redirectUrl && !safeHref(v.settings.disqualify.redirectUrl)?.startsWith("http")) {
      ctx.addIssue({ code: "custom", message: "The disqualified redirect must be a full https:// link", path: ["settings", "disqualify", "redirectUrl"] });
    }
    if (v.settings.redirectUrl && !safeHref(v.settings.redirectUrl)?.startsWith("http")) {
      ctx.addIssue({ code: "custom", message: "The redirect must be a full https:// link", path: ["settings", "redirectUrl"] });
    }
    const cf = v.settings.confirmation;
    if (cf.enabled) {
      if (!cf.subject.trim()) ctx.addIssue({ code: "custom", message: "Confirmation email: add a subject", path: ["settings", "confirmation", "subject"] });
      if (!cf.body.trim()) ctx.addIssue({ code: "custom", message: "Confirmation email: add a message", path: ["settings", "confirmation", "body"] });
      if (!v.fields.some((f) => f.kind === "email")) ctx.addIssue({ code: "custom", message: "Confirmation email: the form needs an email question", path: ["settings", "confirmation"] });
    }
    const sc = v.settings.scoring;
    if (sc.enabled) {
      if (!Object.keys(sc.points).some((id) => ids.has(id))) ctx.addIssue({ code: "custom", message: "Scoring: give points to the answers of at least one choice question", path: ["settings", "scoring", "points"] });
      sc.outcomes.forEach((o, i) => {
        if (o.redirectUrl && !safeHref(o.redirectUrl)?.startsWith("http")) ctx.addIssue({ code: "custom", message: `Scoring: the "${o.label}" redirect must be a full https:// link`, path: ["settings", "scoring", "outcomes", i] });
      });
    }
  });

export async function saveForm(tx: UserTx, subAccountId: string, formId: string, input: z.input<typeof saveFormInput>) {
  const data = saveFormInput.parse(input);
  if (data.settings.notify.userIds.length) {
    // Only people who can work in this client account can be notified.
    const ok = await tx.execute<{ id: string }>(
      sql`select u.id from unnest(${`{${data.settings.notify.userIds.join(",")}}`}::uuid[]) u(id) where app.can_host_for(${subAccountId}::uuid, u.id)`,
    );
    const allowed = new Set(ok.map((r) => r.id));
    if (data.settings.notify.userIds.some((id) => !allowed.has(id))) throw new UserFacingError("Only people on this account's team or the agency team can be notified.");
  }
  const [own] = await tx.select({ id: forms.id }).from(forms).where(and(eq(forms.subAccountId, subAccountId), eq(forms.id, formId)));
  if (!own) throw new UserFacingError("That form no longer exists.");
  // Rename first, so a new answers group is named after the form's new name.
  const renamed = await tx.update(forms).set({ name: data.name }).where(eq(forms.id, formId)).returning({ id: forms.id });
  if (renamed.length === 0) throw new UserFacingError("You don't have access to change forms here.");
  const fields = await mapFormAnswerFields(tx, formId, data.fields, data.settings);
  await tx
    .update(forms)
    .set({ name: data.name, fields, settings: data.settings })
    .where(and(eq(forms.subAccountId, subAccountId), eq(forms.id, formId)));
  return fields;
}

export async function setFormStatus(tx: UserTx, subAccountId: string, formId: string, status: "active" | "paused") {
  await tx
    .update(forms)
    .set({ status: z.enum(["active", "paused"]).parse(status) })
    .where(and(eq(forms.subAccountId, subAccountId), eq(forms.id, formId)));
}

export async function deleteForm(tx: UserTx, subAccountId: string, formId: string) {
  await tx.delete(forms).where(and(eq(forms.subAccountId, subAccountId), eq(forms.id, formId)));
}

export async function listSubmissions(tx: UserTx, subAccountId: string, formId: string, limit = 100) {
  return tx
    .select()
    .from(formSubmissions)
    .where(and(eq(formSubmissions.subAccountId, subAccountId), eq(formSubmissions.formId, formId)))
    .orderBy(descNullsLast(formSubmissions.createdAt))
    .limit(Math.min(limit, 500));
}

/** One response to a form (RLS: the person's own read), or null. */
export async function getSubmission(tx: UserTx, subAccountId: string, formId: string, submissionId: string) {
  if (![subAccountId, formId, submissionId].every((id) => /^[0-9a-f-]{36}$/i.test(id))) return null;
  const [row] = await tx
    .select()
    .from(formSubmissions)
    .where(and(eq(formSubmissions.id, submissionId), eq(formSubmissions.subAccountId, subAccountId), eq(formSubmissions.formId, formId)))
    .limit(1);
  return row ?? null;
}

/**
 * The stored file a response's "File upload" answer lists (RLS: the person's own read of the response), for a
 * download or a signed link; null when the response doesn't list that path.
 */
export async function formSubmissionFile(tx: UserTx, subAccountId: string, formId: string, submissionId: string, path: string): Promise<FormFileAnswer | null> {
  if (![subAccountId, formId, submissionId].every((id) => /^[0-9a-f-]{36}$/i.test(id))) return null;
  const [row] = await tx
    .select({ answers: formSubmissions.answers })
    .from(formSubmissions)
    .where(and(eq(formSubmissions.id, submissionId), eq(formSubmissions.subAccountId, subAccountId), eq(formSubmissions.formId, formId)))
    .limit(1);
  const file = row?.answers.flatMap((a) => formAnswerFiles(a)).find((f) => f.path === path);
  return file && storedFormFilePath(file.path, subAccountId, formId) ? file : null;
}

// ── Public side ─────────────────────────────────────────────────────────────────────

export type PublicForm = FormRecord & {
  subAccountId: string;
  businessName: string;
  branding: { primaryColor?: string; logoUrl?: string };
  customDefs: Pick<CustomFieldDef, "key" | "label" | "type" | "options" | "placeholder">[];
};

/** For visitors (withAnon). Null if the form doesn't exist; paused forms are returned with status "paused". */
type PublicFormRow = {
  id: string;
  sub_account_id: string;
  name: string;
  fields: unknown;
  settings: Record<string, unknown>;
  status: string;
  business_name: string;
  branding: PublicForm["branding"];
  custom_defs: PublicForm["customDefs"];
};

function toPublicForm(r: PublicFormRow): PublicForm {
  const record = toRecord({ id: r.id, name: r.name, status: r.status, fields: r.fields as Record<string, unknown>[], settings: r.settings, updatedAt: new Date() } as typeof forms.$inferSelect);
  return {
    ...record,
    // Who gets notified and the confirmation email are internal: never sent to visitors. (Nor are the AI check's
    // instructions: the submit routes need to know it's on, and only app.form_ai_begin reads them.)
    settings: { ...record.settings, notify: { userIds: [] }, confirmation: DEFAULT_CONFIRMATION, aiCheck: { ...DEFAULT_AI_CHECK, enabled: record.settings.aiCheck.enabled } },
    subAccountId: r.sub_account_id,
    businessName: r.business_name,
    branding: r.branding ?? {},
    customDefs: r.custom_defs ?? [],
  };
}

export async function getPublicForm(tx: UserTx, formId: string): Promise<PublicForm | null> {
  if (!/^[0-9a-f-]{36}$/i.test(formId)) return null;
  const rows = await tx.execute<PublicFormRow>(sql`select * from app.get_public_form(${formId})`);
  return rows[0] ? toPublicForm(rows[0]) : null;
}

/** Several public forms in one query (the same function per id); ids that aren't a live form are left out. */
/**
 * The country a client account's phone fields start on when a form doesn't set its own (docs/FORMS.md "Phone
 * country"): from the account's time zone (Asia/Kolkata → India). Null when the zone names no country. `run` is
 * withService (app.account_time_zones).
 */
export async function accountPhoneCountry(run: <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>, subAccountId: string): Promise<CountryCode | null> {
  const tz = (await accountTimeZones(run, [subAccountId]).catch(() => new Map<string, string>())).get(subAccountId);
  return countryFromTimeZone(tz);
}

export async function getPublicForms(tx: UserTx, formIds: string[]): Promise<PublicForm[]> {
  const ids = [...new Set(formIds.filter((id) => /^[0-9a-f-]{36}$/i.test(id)))];
  if (ids.length === 0) return [];
  const rows = await tx.execute<PublicFormRow>(sql`
    select f.* from unnest(array[${sql.join(ids.map((id) => sql`${id}`), sql`, `)}]::uuid[]) with ordinality as i(id, ord)
    cross join lateral app.get_public_form(i.id) f order by i.ord`);
  return rows.map(toPublicForm);
}

export class FormValidationError extends UserFacingError {
  constructor(public fieldErrors: Record<string, string>) {
    super("Please check the highlighted fields.");
  }
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/** Checks answers against the form (only fields the visitor could see) and splits them up. */
export function validateSubmission(form: PublicForm, raw: FormValues) {
  const errors: Record<string, string> = {};
  const contact: Record<string, string> = {};
  const customRaw: Record<string, string> = {};
  const customFieldIds: Record<string, string> = {};
  // Answers go to their mapped contact fields (every form saves them on the contact).
  const answerValues: Record<string, StoredCustomValue> = {};
  const answerDefs = new Map(form.customDefs.map((d) => [d.key, d]));
  const fieldIds: { email?: string; phone?: string } = {};
  const leads = form.settings.validateLeads;
  const answers: FormAnswer[] = [];
  // "File upload" questions: the uploads their tokens name, checked by their bytes on submit (form-files.ts).
  const uploads: FormUpload[] = [];
  const text = (v: FormValues[string]) => (Array.isArray(v) ? v.join(", ") : (v ?? "")).trim().slice(0, 5000);

  for (const f of visibleFields(form.fields, raw, form.settings.layout)) {
    if (f.kind === "heading" || f.kind === "page_break") continue;
    const value = raw[f.id];
    const str = text(value);
    const label = f.label || f.kind;
    if (f.required && (str === "" || (f.kind === "consent" && str !== "yes"))) {
      errors[f.id] = f.kind === "consent" ? "Please tick this box to continue." : "This field is required.";
      continue;
    }
    if (str === "") continue;
    switch (f.kind) {
      case "email": {
        const p = leads ? parseEmail(str) : EMAIL.test(str) ? ({ ok: true, email: str.toLowerCase() } as const) : ({ ok: false, error: "Enter a valid email address." } as const);
        // Lead validation also turns away lookalikes of the big providers (gmaio.com: "Did you mean …@gmail.com?").
        const typo = p.ok && leads ? checkEmailTypo(p.email) : null;
        if (!p.ok) errors[f.id] = p.error;
        else if (typo && !typo.ok) errors[f.id] = typo.error;
        else {
          contact.email = p.email;
          fieldIds.email = f.id;
        }
        break;
      }
      case "phone": {
        // The visitor picks a country (India by default) and types their number; we store +<code><number>.
        const country = raw[`${f.id}__country`];
        const cc = isCountryCode(country) ? (String(country).toUpperCase() as CountryCode) : DEFAULT_COUNTRY;
        // Lead validation also turns away junk numbers (9999999999, 1234567890).
        const r = leads ? checkLeadPhone(str, cc) : normalizePhone(str, cc);
        if (!r.ok) errors[f.id] = r.error;
        else {
          contact.phone = r.e164;
          fieldIds.phone = f.id;
          answers.push({ label, value: r.e164 });
          continue;
        }
        break;
      }
      case "full_name": {
        // One box for the whole name: "Priya Sharma" is first "Priya", last "Sharma".
        const [first, ...rest] = str.split(/\s+/);
        if (first) contact.first_name = first;
        if (rest.length) contact.last_name = rest.join(" ");
        break;
      }
      case "first_name":
        contact.first_name = str;
        break;
      case "last_name":
        contact.last_name = str;
        break;
      case "company":
        contact.company_name = str;
        break;
      case "number":
        if (!Number.isFinite(Number(str.replace(/,/g, "")))) errors[f.id] = "Enter a number.";
        break;
      case "date":
        if (Number.isNaN(Date.parse(str))) errors[f.id] = "Enter a valid date.";
        break;
      case "select":
      case "radio":
        if (!f.options.includes(str)) errors[f.id] = "Choose one of the options.";
        break;
      case "rating":
        if (!f.options.includes(str)) errors[f.id] = `Pick a rating from ${f.options[0]} to ${f.options[f.options.length - 1]}.`;
        break;
      case "signature":
        // Checked on the raw value: the 5000-character cut above would break a long drawing.
        if (!signaturePath(typeof value === "string" ? value.trim() : "")) errors[f.id] = "Please sign in the box (draw your signature).";
        break;
      case "file": {
        // One token per file (a list when the question takes several).
        const tokens = [...new Set((Array.isArray(value) ? value : [value ?? ""]).map((v) => String(v).trim()).filter(Boolean))];
        const max = formFileMaxCount(f);
        if (tokens.length > max) {
          errors[f.id] = `Attach up to ${max} files.`;
          break;
        }
        const found = tokens.map((t) => verifyFormUploadToken(t, form.subAccountId, form.id, f.id));
        if (found.some((u) => !u)) {
          errors[f.id] = tokens.length > 1 ? "Please attach the files again." : "Please attach the file again.";
          break;
        }
        const list = found as { path: string; name: string }[];
        for (const u of list) uploads.push({ fieldId: f.id, path: u.path, name: u.name, maxBytes: formFileMaxBytes(f), types: formFileTypes(f) });
        // The files themselves are filled in on submit, once their bytes are checked.
        const placeholders = list.map((u) => ({ path: u.path, name: u.name, size: 0, type: "" }));
        const names = list.map((u) => u.name).join(", ").slice(0, 2000);
        answers.push(max > 1 ? { label, value: names, files: placeholders } : { label, value: names, file: placeholders[0]! });
        continue;
      }
      case "checkboxes": {
        const picked = Array.isArray(value) ? value : [str];
        if (picked.some((p) => !f.options.includes(p))) errors[f.id] = "Choose from the options.";
        break;
      }
      case "custom":
        if (f.customFieldKey) {
          customRaw[f.customFieldKey] = Array.isArray(value) ? value.join(", ") : str;
          customFieldIds[f.customFieldKey] = f.id;
        }
        break;
    }
    // Hidden fields for tracking parameters (older popup forms have utm_*): the tracker stores
    // those (submission + Tracking details), so they aren't kept twice as answers.
    if (f.kind === "hidden" && f.param && isTrackingKey(f.param)) continue;
    if (!errors[f.id]) {
      answers.push({ label, value: f.kind === "consent" ? "Yes" : f.kind === "signature" ? String(value).trim() : str });
      const def = ANSWER_FIELD_TYPES[f.kind] && f.customFieldKey ? answerDefs.get(f.customFieldKey) : undefined;
      if (def) {
        const stored = answerToCustomValue(def, Array.isArray(value) ? value : str);
        if (stored !== null) answerValues[def.key] = stored;
      }
    }
  }

  const defs: CustomFieldDef[] = form.customDefs.map((d) => ({ ...d, id: d.key, object: "contact", groupId: null, folder: null, position: 0, isSystem: false, readOnly: false }));
  const parsed = parseCustomValues(defs, customRaw);
  for (const message of parsed.errors) {
    const def = defs.find((d) => message.startsWith(`${d.label}:`));
    if (def) errors[customFieldIds[def.key]!] = message.slice(def.label.length + 1).trim();
  }
  if (Object.keys(errors).length) throw new FormValidationError(errors);
  // A form with one name field (the popup / funnel opt-in's "Name") gets full names: "Priya Sharma" is
  // first "Priya", last "Sharma", as website forms already do, so "Hi {{contact.first_name}}" reads right.
  if (contact.first_name && !contact.last_name && !form.fields.some((f) => f.kind === "last_name")) {
    const [first, ...rest] = contact.first_name.split(/\s+/);
    if (rest.length) {
      contact.first_name = first!;
      contact.last_name = rest.join(" ");
    }
  }
  return { contact, custom: { ...answerValues, ...parsed.set }, answers, uploads, fieldIds, disqualified: isDisqualified(form.fields, form.settings.disqualify, raw, form.settings.layout) };
}

export type LeadCheckOptions = { resolveMx?: ResolveMx; mailbox?: MailboxChecker | null; phone?: PhoneChecker | null };

/**
 * Lead validation on the server, after the field checks (only when the form has it on): the email
 * must be deliverable (blocklist, mail servers, the agency's paid checker if any), and, when an
 * OTP provider is registered and the form asks for it, the phone's one-time code must match. The
 * agency's paid phone checker comes last, only when all else passed: each lookup costs a credit.
 * (The free phone check ran in validateSubmission, so a malformed number never gets here.)
 */
async function checkLeads(form: PublicForm, raw: FormValues, v: ReturnType<typeof validateSubmission>, opts: LeadCheckOptions) {
  const errors: Record<string, string> = {};
  if (form.settings.validateLeads && v.contact.email && v.fieldIds.email) {
    const r = await checkLeadEmail(v.contact.email, opts);
    if (!r.ok) errors[v.fieldIds.email] = r.error;
  }
  const otp = getPhoneOtpHook();
  if (form.settings.verifyPhoneOtp && otp && v.contact.phone && v.fieldIds.phone) {
    const code = String(raw[`${v.fieldIds.phone}__otp`] ?? "").trim();
    if (!code || !(await otp.verify(v.contact.phone, code))) errors[v.fieldIds.phone] = "Enter the code we sent to this number.";
  }
  if (form.settings.validateLeads && opts.phone && v.contact.phone && v.fieldIds.phone && !Object.keys(errors).length) {
    const r = await opts.phone(v.contact.phone);
    if (!r.ok) errors[v.fieldIds.phone] = r.error;
  }
  if (Object.keys(errors).length) throw new FormValidationError(errors);
}

/**
 * Two-step forms (settings.saveFirstStep): the visitor finished the first step of a multi-step
 * form, so save them as a contact now (withAnon, app.save_form_lead) and start "Started a form"
 * automations. Only the first step's fields are checked and kept; the answers come on submit.
 * Returns false when there's nothing to save (no email or phone in the first step).
 */
export async function saveFormLead(tx: UserTx, formId: string, raw: FormValues, leadOpts: Pick<LeadCheckOptions, "resolveMx"> = {}): Promise<boolean> {
  const form = await getPublicForm(tx, formId);
  if (!form || form.status !== "active") throw new UserFacingError("This form isn't accepting responses right now.");
  if (!form.settings.saveFirstStep) throw new UserFacingError("This form saves answers when it's submitted.");
  const steps = formSteps(form.fields, raw, form.settings.layout);
  if (steps.length < 2) throw new UserFacingError("This form has only one step.");
  const first: PublicForm = { ...form, fields: steps[0]!.fields, settings: { ...form.settings, verifyPhoneOtp: false } };
  const checked = validateSubmission(first, raw);
  if (!checked.contact.email && !checked.contact.phone) return false;
  await checkLeads(first, raw, checked, leadOpts);
  await tx.execute(sql`select app.save_form_lead(${formId}, ${JSON.stringify(checked.contact)}::jsonb, ${JSON.stringify(checked.custom)}::jsonb)`);
  return true;
}

/**
 * Records a visitor's submission (withAnon). Returns what to show next. `tracking` is what the
 * submit route captured (captureRequestTracking): stored on the submission and, by the write
 * rules in docs/FORMS.md "Tracking", on the contact.
 */
export async function submitForm(
  tx: UserTx,
  formId: string,
  raw: FormValues,
  meta: Record<string, string>,
  leadOpts: LeadCheckOptions = {},
  tracking: TrackingValues = {},
  fileStore: FormFileStore | null = null,
  /** "AI answer check": the response whose answers they're correcting (a checked fix token). Then `tx` is withService. */
  fixSubmissionId: string | null = null,
) {
  let form = await getPublicForm(tx, formId);
  if (!form || form.status !== "active") throw new UserFacingError("This form isn't accepting responses right now.");
  // A correction goes onto the same response. Files were stored with the first try, so they stay as they are.
  const fixing = fixSubmissionId ? await fixableSubmission(tx, form.id, fixSubmissionId) : null;
  if (fixing) form = { ...form, fields: form.fields.filter((f) => f.kind !== "file") };
  const checked = validateSubmission(form, raw);
  await checkLeads(form, raw, checked, leadOpts);
  const { contact, custom, answers, disqualified } = checked;
  // "File upload" answers: once everything else passed, each file is read back and checked by its bytes.
  if (checked.uploads.length) {
    if (!fileStore) throw new FormValidationError(Object.fromEntries(checked.uploads.map((u) => [u.fieldId, "Files can't be attached to this form here."])));
    const { files, errors } = await finishFormUploads(checked.uploads, form.subAccountId, form.id, fileStore);
    if (Object.keys(errors).length) throw new FormValidationError(errors);
    const stored = (f: FormFileAnswer) => files.get(f.path) ?? f;
    for (const a of answers) {
      if (a.file) a.file = stored(a.file);
      if (a.files) a.files = a.files.map(stored);
      if (a.file || a.files) a.value = formAnswerFiles(a).map((f) => f.name).join(", ").slice(0, 2000);
    }
  }
  // Scored surveys: the total and its outcome go on the response; app.submit_form adds the outcome's
  // tags and saves the total in the chosen contact field (from survey_outcome / survey_score below).
  const sc = form.settings.scoring;
  const score = sc.enabled ? surveyScore(form.fields, sc, raw, form.settings.layout) : null;
  const outcomeIndex = score !== null && !disqualified ? surveyOutcome(sc, score) : null;
  const outcome = outcomeIndex !== null ? sc.outcomes[outcomeIndex]! : null;
  if (fixing) answers.push(...fixing.answers.filter((a) => a.file || a.files));
  if (score !== null) answers.push({ label: "Score", value: outcome ? `${score} (${outcome.label})` : String(score) });
  // Older forms have hidden fields for tracking parameters: their values fill the tracking when the
  // tracker had no touch (a touch stays whole).
  const hidden: TrackingValues = {};
  for (const f of visibleFields(form.fields, raw, form.settings.layout)) {
    const v = raw[f.id];
    if (f.kind === "hidden" && f.param && isTrackingKey(f.param) && typeof v === "string" && v.trim()) hidden[f.param] = v.trim();
  }
  const fullTracking = Object.keys(hidden).length ? fillFromBrowser(cleanTracking(tracking), sanitizeIncoming(hidden)) : tracking;
  const cleanMeta: Record<string, string> = Object.fromEntries(
    Object.entries(meta)
      .filter(([k, v]) => /^[a-z_]{1,40}$/.test(k) && !k.startsWith("survey_") && typeof v === "string")
      // forms.js's internal parameters (asr_trk, asr_style…) never stay on a stored address.
      .map(([k, v]) => [k, (((k === "page" || k === "referrer") && cleanPageUrl(v)) || v).slice(0, 300)])
      .slice(0, 15),
  );
  if (score !== null) cleanMeta.survey_score = String(Math.max(-9999999, Math.min(9999999, score)));
  if (outcomeIndex !== null) cleanMeta.survey_outcome = String(outcomeIndex);
  const [saved] = await tx.execute<{ id: string | null }>(
    fixing
      ? sql`select app.form_ai_resubmit(${fixSubmissionId}::uuid, ${JSON.stringify(contact)}::jsonb, ${JSON.stringify(custom)}::jsonb, ${JSON.stringify(answers)}::jsonb, ${JSON.stringify(cleanMeta)}::jsonb, ${disqualified}, ${JSON.stringify(cleanTracking(fullTracking))}::jsonb) as id`
      : sql`select app.submit_form(${formId}, ${JSON.stringify(contact)}::jsonb, ${JSON.stringify(custom)}::jsonb, ${JSON.stringify(answers)}::jsonb, ${JSON.stringify(cleanMeta)}::jsonb, ${disqualified}, ${JSON.stringify(cleanTracking(fullTracking))}::jsonb) as id`,
  );
  // The contact the response went to: only for the server (the checkout hand-off), never sent to the browser.
  const contactId = saved?.id ?? null;
  // With contactLink on, the next page of this account gets a signed contact link (asr_c), so it can greet them by name (contact-links.ts).
  // After an AI answer check it's also their pass to the booking page (form-ai-check.ts), so it always goes along.
  const { aiCheck, contactLink } = form.settings;
  const subAccountId = form.subAccountId;
  const link = async (url: string | null) => (contactLink || (aiCheck.enabled && !disqualified) ? withContactLink(tx, url, contactId, subAccountId) : url);
  // The caller then runs the check (runFormAiCheck) and shows the next step only if they pass.
  const aiReview = aiCheck.enabled && !disqualified ? { form, raw } : null;
  if (disqualified) {
    const d = form.settings.disqualify;
    return { disqualified, successMessage: d.message, redirectUrl: await link(d.redirectUrl ? safeHref(d.redirectUrl) : null), contactId, subAccountId, aiReview };
  }
  if (score !== null) {
    const label = outcome?.label ?? "";
    // {{score}} and {{outcome}} in the redirect pass them on, e.g. to a booking page (?assess_score={{score}}&assess_tier={{outcome}}).
    const redirect = outcome?.redirectUrl || (await formRedirect(tx, form.settings.redirectUrl, meta.page));
    return { disqualified, successMessage: fillScore(outcome?.message || form.settings.successMessage, score, label), redirectUrl: await link(redirect ? safeHref(fillScoreUrl(redirect, score, label)) : null), score, outcome: outcome?.label ?? null, contactId, subAccountId, aiReview };
  }
  const redirect = await formRedirect(tx, form.settings.redirectUrl, meta.page);
  return { disqualified, successMessage: form.settings.successMessage, redirectUrl: await link(redirect ? safeHref(redirect) : null), contactId, subAccountId, aiReview };
}

/** The rejected response being corrected (withService); refuses when it can't be changed any more. */
async function fixableSubmission(tx: UserTx, formId: string, submissionId: string): Promise<{ answers: FormAnswer[] }> {
  const [row] = await tx.execute<{ s: { form_id: string; status: string | null; attempts: number; answers: FormAnswer[] | null } | null }>(sql`select app.form_ai_fixable(${submissionId}::uuid) as s`);
  const s = row?.s;
  if (!s || s.form_id !== formId || s.status !== "rejected" || s.attempts >= MAX_AI_FIXES) throw new UserFacingError("These answers can't be changed any more. Please reload the page and try again.");
  return { answers: s.answers ?? [] };
}

/**
 * The form's redirect, unless it was sent from a page with a booking calendar and points at the step people reach once
 * they've booked: there the form only saves their details and they stay to pick a time (booking-step.ts).
 */
async function formRedirect(tx: UserTx, redirectUrl: string | null | undefined, page: string | undefined): Promise<string | null> {
  if (!redirectUrl) return null;
  return (await formSkipsBooking(tx, typeof page === "string" ? page : null, redirectUrl)) ? null : redirectUrl;
}

export const newFieldId = () => randomUUID().slice(0, 8);

/** One answer on a response; "File upload" answers carry the stored file (the value is its name). */
export type FormAnswer = { label: string; value: string; file?: FormFileAnswer; files?: FormFileAnswer[] };

// ── Team notifications (runner, withService) ────────────────────────────────────────────

type DueNotification = {
  submission_id: string;
  sub_account_id: string;
  form_id: string;
  form_name: string;
  account_name: string;
  contact_id: string | null;
  answers: { label: string; value: string }[];
  disqualified: boolean;
  created_at: string | Date;
  recipients: string[];
};

/** The email a team member gets for one new response. */
export function formNotificationEmail(n: Pick<DueNotification, "form_name" | "account_name" | "answers" | "disqualified" | "sub_account_id" | "contact_id" | "form_id">, origin: string | null) {
  const lines = n.answers.map((a) => `${a.label}: ${answerText(a.value)}`);
  const link = origin ? (n.contact_id ? `${origin}/s/${n.sub_account_id}/contacts/${n.contact_id}` : `${origin}/s/${n.sub_account_id}/forms/${n.form_id}`) : null;
  const text = [
    `New response to "${n.form_name}" in ${n.account_name}${n.disqualified ? " (disqualified by an answer)" : ""}.`,
    "",
    ...(lines.length ? lines : ["(No answers)"]),
    ...(link ? ["", `Open it: ${link}`] : []),
  ].join("\n");
  return { subject: `New response: ${n.form_name} (${n.account_name})`.slice(0, 200), text };
}

/** Emails the chosen team members about new responses (each response once). */
export async function runFormNotifications(
  run: <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>,
  opts: { limit?: number; send?: (m: { to: string; subject: string; text: string; brand?: EmailBrand | null }) => Promise<unknown>; origin?: string | null } = {},
) {
  const send = opts.send ?? ((m: { to: string; subject: string; text: string; brand?: EmailBrand | null }) => import("./platform-email").then((pe) => pe.sendPlatformEmail(m)));
  const origin = opts.origin === undefined ? (await import("./trigger-links")).appOrigin() : opts.origin;
  const due = await run((tx) => tx.execute<DueNotification>(sql`select * from app.form_notifications_due(${opts.limit ?? 50}::int)`));
  // Each account's agency look (name, logo, colour); ASR Media Pro's if the lookup fails.
  const brands = due.length
    ? await run((tx) => import("./auth-email-sender").then((m) => m.subAccountEmailBrands(tx, due.map((n) => n.sub_account_id)))).catch(() => new Map<string, EmailBrand>())
    : new Map<string, EmailBrand>();
  let sent = 0;
  for (const n of due) {
    const email = formNotificationEmail(n, origin);
    const brand = brands.get(n.sub_account_id) ?? null;
    for (const to of n.recipients ?? []) {
      try {
        await send({ to, ...email, brand });
        sent++;
      } catch (error) {
        console.error("form notification failed", n.submission_id, error);
      }
    }
  }
  return { responses: due.length, sent };
}

// ── Confirmation email to the person who filled the form in (runner, withService) ──────────────

type DueConfirmation = {
  submission_id: string;
  sub_account_id: string;
  form_id: string;
  form_name: string;
  account_name: string;
  contact_id: string;
  email: string;
  first_name: string | null;
  last_name: string | null;
  answers: { label: string; value: string }[] | null;
  subject: string;
  body: string;
  /** Business phone and address (app.account_merge_details), added before sending. */
  location_phone?: string | null;
  location_address?: string | null;
};

/** The confirmation's subject and text: merge tags filled ({{contact.first_name}}, {{form.answers}}, …). */
export function formConfirmationEmail(c: Omit<DueConfirmation, "submission_id" | "sub_account_id" | "form_id" | "contact_id">, timeZone?: string) {
  const answers = (c.answers ?? []).map((a) => `${a.label}: ${answerText(a.value)}`).join("\n");
  const ctx = {
    contact: { first_name: c.first_name ?? "", last_name: c.last_name ?? "", name: [c.first_name, c.last_name].filter(Boolean).join(" "), email: c.email },
    location: locationMergeFields(c.account_name, c.location_phone, c.location_address),
    form: { name: c.form_name, answers },
    timeZone,
  };
  const subject = renderTemplate(c.subject, ctx).replace(/\s+/g, " ").trim().slice(0, 200);
  const text = renderTemplate(c.body, ctx).replace(/\n{3,}/g, "\n\n").trim().slice(0, 5000);
  return { subject: subject || `Thanks for filling in ${c.form_name}`, text };
}

/** Emails each new response's contact the form's confirmation, from the client account's own email. */
export async function runFormConfirmations(run: <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>, opts: { limit?: number; deps?: Parameters<typeof deliverMessage>[2] } = {}) {
  const due = await run((tx) => tx.execute<DueConfirmation>(sql`select * from app.form_confirmations_due(${opts.limit ?? 50}::int)`));
  let sent = 0;
  const accounts = await accountMergeDetails(run, due.map((c) => c.sub_account_id)).catch(() => new Map<string, AccountMergeDetails>());
  for (const c of due) {
    try {
      const a = accounts.get(c.sub_account_id);
      const email = formConfirmationEmail({ ...c, location_phone: a?.phone, location_address: a?.address }, a?.timezone);
      const status = await run(async (tx) => {
        const [row] = await tx.execute<{ id: string | null }>(sql`select app.queue_system_email(${c.sub_account_id}::uuid, ${c.contact_id}::uuid, ${email.subject}, ${email.text}) as id`);
        if (!row?.id) return "failed" as const;
        return deliverMessage(tx, { messageId: row.id, subAccountId: c.sub_account_id, channel: "email", to: c.email, subject: email.subject, body: email.text }, opts.deps);
      });
      if (status === "sent") sent++;
    } catch (error) {
      console.error("form confirmation failed", c.submission_id, error);
    }
  }
  return { responses: due.length, sent };
}

/**
 * The check behind a field's blur on a public form (no submission): one email or phone value,
 * with the form's lead validation. Paid mailbox and phone checks run on submit only.
 */
export async function checkFormField(form: PublicForm, fieldId: string, value: string, country: unknown, opts: Pick<LeadCheckOptions, "resolveMx"> = {}): Promise<{ ok: true } | { ok: false; error: string }> {
  const f = form.fields.find((x) => x.id === fieldId);
  if (!f || (f.kind !== "email" && f.kind !== "phone")) return { ok: false, error: "Unknown field." };
  const raw: FormValues = { [fieldId]: value, [`${fieldId}__country`]: typeof country === "string" ? country : "" };
  const single = { ...form, fields: [{ ...f, required: true, showIf: null }] } as PublicForm;
  try {
    const v = validateSubmission(single, raw);
    if (f.kind === "email" && form.settings.validateLeads) {
      const r = await checkLeadEmail(v.contact.email!, { resolveMx: opts.resolveMx });
      if (!r.ok) return r;
    }
    return { ok: true };
  } catch (error) {
    if (error instanceof FormValidationError) return { ok: false, error: error.fieldErrors[fieldId] ?? "Check this field." };
    throw error;
  }
}
