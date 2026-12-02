import { DEFAULT_COUNTRY, isCountryCode, normalizePhone, type CountryCode } from "./phone";
import { formSubmissions, forms, type UserTx } from "@asr/db";
import { and, desc, eq, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { parseCustomValues, type CustomFieldDef } from "./custom-fields";
import { isPermissionDenied, UserFacingError } from "./errors";
import {
  DEFAULT_FIELDS,
  DEFAULT_FORM_SETTINGS,
  formFieldSchema,
  formSettingsSchema,
  isDisqualified,
  visibleFields,
  type FormField,
  type FormSettings,
  type FormValues,
} from "./form-schema";
import { safeHref } from "./page-schema";

const nameInput = z.string().trim().min(1, "Give the form a name").max(120);

export async function listForms(tx: UserTx, subAccountId: string) {
  return tx
    .select({
      id: forms.id,
      name: forms.name,
      status: forms.status,
      updatedAt: forms.updatedAt,
      submissions: sql<number>`(select count(*)::int from ${formSubmissions} s where s.form_id = forms.id)`,
      lastSubmissionAt: sql<Date | null>`(select max(s.created_at) from ${formSubmissions} s where s.form_id = forms.id)`,
    })
    .from(forms)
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
  initial: { fields?: FormField[]; settings?: Partial<FormSettings> } = {},
) {
  try {
    const [row] = await tx
      .insert(forms)
      .values({
        agencyId: scope.agencyId,
        subAccountId: scope.subAccountId,
        name: nameInput.parse(name),
        fields: initial.fields ?? DEFAULT_FIELDS,
        settings: { ...DEFAULT_FORM_SETTINGS, ...initial.settings },
        createdBy: scope.userId,
      })
      .returning({ id: forms.id });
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
      if (["select", "radio", "checkboxes"].includes(f.kind) && f.options.length === 0) ctx.addIssue({ code: "custom", message: `"${f.label}" needs at least one choice`, path: ["fields", i] });
      if (f.showIf && !ids.has(f.showIf.fieldId)) ctx.addIssue({ code: "custom", message: `"${f.label}" can only depend on a field above it`, path: ["fields", i] });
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
  await tx
    .update(forms)
    .set({ name: data.name, fields: data.fields, settings: data.settings })
    .where(and(eq(forms.subAccountId, subAccountId), eq(forms.id, formId)));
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
    .orderBy(desc(formSubmissions.createdAt))
    .limit(Math.min(limit, 500));
}

// ── Public side ─────────────────────────────────────────────────────────────────────

export type PublicForm = FormRecord & {
  subAccountId: string;
  businessName: string;
  branding: { primaryColor?: string; logoUrl?: string };
  customDefs: Pick<CustomFieldDef, "key" | "label" | "type" | "options" | "placeholder">[];
};

/** For visitors (withAnon). Null if the form doesn't exist; paused forms are returned with status "paused". */
export async function getPublicForm(tx: UserTx, formId: string): Promise<PublicForm | null> {
  if (!/^[0-9a-f-]{36}$/i.test(formId)) return null;
  const rows = await tx.execute<{
    id: string;
    sub_account_id: string;
    name: string;
    fields: unknown;
    settings: Record<string, unknown>;
    status: string;
    business_name: string;
    branding: PublicForm["branding"];
    custom_defs: PublicForm["customDefs"];
  }>(sql`select * from app.get_public_form(${formId})`);
  const r = rows[0];
  if (!r) return null;
  const record = toRecord({ id: r.id, name: r.name, status: r.status, fields: r.fields as Record<string, unknown>[], settings: r.settings, updatedAt: new Date() } as typeof forms.$inferSelect);
  return {
    ...record,
    // Who gets notified is internal: never sent to visitors.
    settings: { ...record.settings, notify: { userIds: [] } },
    subAccountId: r.sub_account_id,
    businessName: r.business_name,
    branding: r.branding ?? {},
    customDefs: r.custom_defs ?? [],
  };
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
  const answers: { label: string; value: string }[] = [];
  const text = (v: FormValues[string]) => (Array.isArray(v) ? v.join(", ") : (v ?? "")).trim().slice(0, 5000);

  for (const f of visibleFields(form.fields, raw)) {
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
      case "email":
        if (!EMAIL.test(str)) errors[f.id] = "Enter a valid email address.";
        else contact.email = str.toLowerCase();
        break;
      case "phone": {
        // The visitor picks a country (India by default) and types their number; we store +<code><number>.
        const country = raw[`${f.id}__country`];
        const r = normalizePhone(str, isCountryCode(country) ? (String(country).toUpperCase() as CountryCode) : DEFAULT_COUNTRY);
        if (!r.ok) errors[f.id] = r.error;
        else {
          contact.phone = r.e164;
          answers.push({ label, value: r.e164 });
          continue;
        }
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
    if (!errors[f.id]) answers.push({ label, value: f.kind === "consent" ? "Yes" : str });
  }

  const defs = form.customDefs.map((d) => ({ ...d, id: d.key, object: "contact", folder: null, position: 0 })) as unknown as CustomFieldDef[];
  const parsed = parseCustomValues(defs, customRaw);
  for (const message of parsed.errors) {
    const def = defs.find((d) => message.startsWith(`${d.label}:`));
    if (def) errors[customFieldIds[def.key]!] = message.slice(def.label.length + 1).trim();
  }
  if (Object.keys(errors).length) throw new FormValidationError(errors);
  return { contact, custom: parsed.set, answers, disqualified: isDisqualified(form.fields, form.settings.disqualify, raw) };
}

/** Records a visitor's submission (withAnon). Returns what to show next. */
export async function submitForm(tx: UserTx, formId: string, raw: FormValues, meta: Record<string, string>) {
  const form = await getPublicForm(tx, formId);
  if (!form || form.status !== "active") throw new UserFacingError("This form isn't accepting responses right now.");
  const { contact, custom, answers, disqualified } = validateSubmission(form, raw);
  const cleanMeta = Object.fromEntries(Object.entries(meta).filter(([k, v]) => /^[a-z_]{1,40}$/.test(k) && typeof v === "string").map(([k, v]) => [k, v.slice(0, 300)]).slice(0, 15));
  await tx.execute(
    sql`select app.submit_form(${formId}, ${JSON.stringify(contact)}::jsonb, ${JSON.stringify(custom)}::jsonb, ${JSON.stringify(answers)}::jsonb, ${JSON.stringify(cleanMeta)}::jsonb, ${disqualified})`,
  );
  if (disqualified) {
    const d = form.settings.disqualify;
    return { disqualified, successMessage: d.message, redirectUrl: d.redirectUrl ? safeHref(d.redirectUrl) : null };
  }
  return { disqualified, successMessage: form.settings.successMessage, redirectUrl: form.settings.redirectUrl ? safeHref(form.settings.redirectUrl) : null };
}

export const newFieldId = () => randomUUID().slice(0, 8);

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
  const lines = n.answers.map((a) => `${a.label}: ${a.value}`);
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
  opts: { limit?: number; send?: (m: { to: string; subject: string; text: string }) => Promise<unknown>; origin?: string | null } = {},
) {
  const send = opts.send ?? ((m: { to: string; subject: string; text: string }) => import("./platform-email").then((pe) => pe.sendPlatformEmail(m)));
  const origin = opts.origin === undefined ? (await import("./trigger-links")).appOrigin() : opts.origin;
  const due = await run((tx) => tx.execute<DueNotification>(sql`select * from app.form_notifications_due(${opts.limit ?? 50}::int)`));
  let sent = 0;
  for (const n of due) {
    const email = formNotificationEmail(n, origin);
    for (const to of n.recipients ?? []) {
      try {
        await send({ to, ...email });
        sent++;
      } catch (error) {
        console.error("form notification failed", n.submission_id, error);
      }
    }
  }
  return { responses: due.length, sent };
}
