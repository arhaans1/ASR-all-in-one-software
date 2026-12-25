import { agencies, billingDocumentTemplates, billingDocuments, profiles, subAccounts, type DocumentLine, type TemplateScheduleItem, type UserTx } from "@asr/db";
import { and, asc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { getContact } from "./contacts";
import { listCustomFields } from "./custom-fields";
import { buildMergeContext, listCustomValues, renderTemplate } from "./custom-values";
import { DOCUMENT_KINDS, todayInIndia, type DocumentKind } from "./document-math";
import { createDocument, documentFieldsInput, lineInput } from "./documents";
import { isPermissionDenied, isUniqueViolation, UserFacingError } from "./errors";

/**
 * Document templates (docs/DOCUMENTS.md "Templates"), like GoHighLevel's document and invoice templates: a proposal,
 * estimate, contract or invoice's lines, text and settings saved under a name, to start new documents from. Dates are
 * kept as days after the document's date, so a template's "due in 15 days" or "advance now, balance in 30 days" works
 * on any day. Merge fields ({{contact.first_name}}, {{custom_values.*}}, {{location.name}}, {{right_now.date}}…) in
 * the title and text are filled for the document's contact when it's made. Row-level security: payments users read
 * them; payments.manage writes them.
 */

type Scope = { agencyId: string; subAccountId: string; userId: string };

const NO_PERMISSION = "You need permission to manage payments to do that.";

function friendly(error: unknown): never {
  const cause = (error as { cause?: { code?: string } }).cause ?? (error as { code?: string });
  if (isUniqueViolation(error)) throw new UserFacingError("Another template already has that name.");
  if (isPermissionDenied(error)) throw new UserFacingError(NO_PERMISSION);
  if (cause?.code === "22023") throw new UserFacingError("Check the payment schedule: two to twelve parts that add up to 100%, in order of their days.");
  if (cause?.code === "23514") throw new UserFacingError("Check the details: something is too long or not in the right format.");
  throw error;
}

const optional = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((v) => v || null);

/** A template's schedule: 2 to 12 parts (percent of the total, due a number of days after the document's date). */
export const templateScheduleInput = z
  .array(
    z.object({
      percent: z.coerce.number().gt(0, "Each part needs a share above 0%").lt(100).multipleOf(0.01),
      days: z.coerce.number().int("Days are whole days").min(0, "Days can't be negative").max(365, "Up to 365 days"),
      label: optional(60),
    }),
  )
  .min(2, "A schedule has at least two parts")
  .max(12, "Up to 12 parts")
  .superRefine((parts, ctx) => {
    const total = Math.round(parts.reduce((a, p) => a + p.percent, 0) * 100) / 100;
    if (total !== 100) ctx.addIssue({ code: "custom", message: `The parts add up to ${total}%; they need to add up to 100%.` });
    if (parts.some((p, i) => i > 0 && p.days < parts[i - 1]!.days)) ctx.addIssue({ code: "custom", message: "Put the parts in order of their days." });
  });

export const documentTemplateInput = z.object({
  kind: z.enum(DOCUMENT_KINDS),
  name: z.string().trim().min(1, "Give the template a name").max(80, "Up to 80 characters"),
  title: optional(200),
  gstMode: z.enum(["gst", "non_gst"]).default("gst"),
  lines: z.array(lineInput).max(100, "Up to 100 lines").default([]),
  body: optional(50000),
  notes: optional(5000),
  terms: optional(20000),
  showBankDetails: z.boolean().default(true),
  paymentLink: z.boolean().default(false),
  requiresSignature: z.boolean().optional(),
  /** Due (invoices) or valid until (proposals, estimates) this many days after the document's date; null for none. */
  dueDays: z.coerce.number().int().min(0).max(365, "Up to 365 days").nullish().transform((v) => v ?? null),
  /** Invoices: the payment schedule by days after the document's date. */
  paymentSchedule: templateScheduleInput.nullish().transform((v) => v ?? null),
  /** Proposals, estimates and contracts: fields the client fills in (docs/DOCUMENTS.md "Fields for the client"). */
  fields: documentFieldsInput.default([]),
});
export type DocumentTemplateInput = z.input<typeof documentTemplateInput>;
export type DocumentTemplateRow = typeof billingDocumentTemplates.$inferSelect;

function values(data: z.output<typeof documentTemplateInput>) {
  return {
    kind: data.kind,
    name: data.name,
    title: data.title,
    gstMode: data.gstMode,
    lines: data.lines as unknown as DocumentLine[],
    body: data.body,
    notes: data.notes,
    terms: data.terms,
    showBankDetails: data.showBankDetails,
    paymentLink: data.paymentLink,
    requiresSignature: data.kind === "contract" ? true : (data.requiresSignature ?? false),
    dueDays: data.kind === "contract" ? null : data.dueDays,
    paymentSchedule: data.kind === "invoice" ? (data.paymentSchedule as TemplateScheduleItem[] | null) : null,
    fields: data.kind === "invoice" ? [] : data.fields,
  };
}

/** The account's templates (one kind, or all), by kind then name. */
export async function listDocumentTemplates(tx: UserTx, subAccountId: string, opts: { kind?: DocumentKind } = {}) {
  const where = [eq(billingDocumentTemplates.subAccountId, subAccountId)];
  if (opts.kind) where.push(eq(billingDocumentTemplates.kind, opts.kind));
  const rows = await tx
    .select()
    .from(billingDocumentTemplates)
    .where(and(...where))
    .orderBy(asc(billingDocumentTemplates.kind), asc(sql`lower(${billingDocumentTemplates.name})`));
  return rows.map((r) => ({ ...r, kind: r.kind as DocumentKind }));
}

export async function getDocumentTemplate(tx: UserTx, subAccountId: string, id: string) {
  const [row] = await tx
    .select()
    .from(billingDocumentTemplates)
    .where(and(eq(billingDocumentTemplates.subAccountId, subAccountId), eq(billingDocumentTemplates.id, id)));
  return row ? { ...row, kind: row.kind as DocumentKind } : null;
}

export async function createDocumentTemplate(tx: UserTx, scope: Scope, input: DocumentTemplateInput): Promise<string> {
  const data = documentTemplateInput.parse(input);
  try {
    const [row] = await tx
      .insert(billingDocumentTemplates)
      .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, ...values(data), createdBy: scope.userId })
      .returning({ id: billingDocumentTemplates.id });
    return row!.id;
  } catch (error) {
    friendly(error);
  }
}

export async function updateDocumentTemplate(tx: UserTx, subAccountId: string, id: string, input: DocumentTemplateInput) {
  const data = documentTemplateInput.parse(input);
  try {
    const rows = await tx
      .update(billingDocumentTemplates)
      .set(values(data))
      .where(and(eq(billingDocumentTemplates.subAccountId, subAccountId), eq(billingDocumentTemplates.id, id)))
      .returning({ id: billingDocumentTemplates.id });
    if (!rows.length) throw new UserFacingError("That template is gone, or you need permission to manage payments.");
  } catch (error) {
    if (error instanceof UserFacingError) throw error;
    friendly(error);
  }
}

export async function deleteDocumentTemplate(tx: UserTx, subAccountId: string, id: string) {
  const rows = await tx
    .delete(billingDocumentTemplates)
    .where(and(eq(billingDocumentTemplates.subAccountId, subAccountId), eq(billingDocumentTemplates.id, id)))
    .returning({ id: billingDocumentTemplates.id })
    .catch((error: { cause?: { code?: string }; code?: string }) => {
      if ((error.cause?.code ?? error.code) === "23503") throw new UserFacingError("A recurring invoice uses this template. Remove that first.");
      throw error;
    });
  if (!rows.length) throw new UserFacingError("That template is gone, or you need permission to manage payments.");
}

const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
const addDays = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const clampDays = (n: number) => Math.min(365, Math.max(0, n));

/**
 * Saves a document as a template under a name: its kind, lines, text and settings. Its due date and schedule dates
 * become days after its date. The client, number and dates aren't kept. With `replaceId`, it overwrites that
 * template instead (how a template's lines are changed: start a document from it, edit, save it back).
 */
export async function saveDocumentAsTemplate(tx: UserTx, scope: Scope, documentId: string, name: string, opts: { replaceId?: string | null } = {}): Promise<string> {
  const [d] = await tx
    .select()
    .from(billingDocuments)
    .where(and(eq(billingDocuments.subAccountId, scope.subAccountId), eq(billingDocuments.id, documentId)));
  if (!d) throw new UserFacingError("Document not found.");
  const schedule = d.kind === "invoice" && d.paymentSchedule?.length
    ? d.paymentSchedule.map((p) => ({ percent: p.percent, days: clampDays(daysBetween(d.issueDate, p.dueDate)), label: p.label ?? null }))
    : null;
  const input: DocumentTemplateInput = {
    kind: d.kind as DocumentKind,
    name,
    title: d.title,
    gstMode: d.gstMode as "gst" | "non_gst",
    lines: d.lines.map((l) => ({ productId: l.productId ?? null, name: l.name, description: l.description ?? null, hsnSac: l.hsnSac ?? null, qty: l.qty, unitPrice: l.unitPrice, rate: l.rate, optional: l.optional, selected: l.selected, qtyEditable: l.qtyEditable, maxQty: l.maxQty })),
    body: d.body,
    notes: d.notes,
    terms: d.terms,
    showBankDetails: d.showBankDetails,
    paymentLink: d.paymentLink,
    requiresSignature: d.requiresSignature,
    dueDays: d.dueDate && d.kind !== "contract" ? clampDays(daysBetween(d.issueDate, d.dueDate)) : null,
    paymentSchedule: schedule,
    fields: d.fields,
  };
  if (!opts.replaceId) return createDocumentTemplate(tx, scope, input);
  await updateDocumentTemplate(tx, scope.subAccountId, opts.replaceId, input);
  return opts.replaceId;
}

/**
 * A new draft from a template for a contact (or none): the template's lines, text and settings, dated today (India),
 * with the due date and schedule worked out from its days, and merge fields in the title and text filled for the
 * contact. The contact's billing details fill in the client, as for any new document.
 */
export async function createDocumentFromTemplate(
  tx: UserTx,
  scope: Scope,
  templateId: string,
  opts: { contactId?: string | null; dealId?: string | null; title?: string | null; issueDate?: string; now?: Date } = {},
): Promise<string> {
  const t = await getDocumentTemplate(tx, scope.subAccountId, templateId);
  if (!t) throw new UserFacingError("That template is gone.");
  const fill = await mergeFiller(tx, scope, opts.contactId ?? null, opts.now);
  const issueDate = opts.issueDate ?? todayInIndia();
  const title = opts.title?.trim() || (t.title ? fill(t.title) : null);
  return createDocument(tx, scope, {
    kind: t.kind,
    contactId: opts.contactId ?? null,
    dealId: opts.dealId ?? null,
    title: title || null,
    gstMode: t.gstMode as "gst" | "non_gst",
    issueDate,
    dueDate: t.dueDays === null ? null : addDays(issueDate, t.dueDays),
    lines: t.lines.map((l) => ({ ...l, name: fill(l.name) || l.name, description: l.description ? fill(l.description) : null })),
    body: t.body ? fill(t.body) : null,
    notes: t.notes ? fill(t.notes) : null,
    terms: t.terms ? fill(t.terms) : null,
    showBankDetails: t.showBankDetails,
    paymentLink: t.paymentLink,
    requiresSignature: t.requiresSignature,
    paymentSchedule: t.kind === "invoice" && t.paymentSchedule?.length
      ? t.paymentSchedule.map((p) => ({ percent: p.percent, dueDate: addDays(issueDate, p.days), label: p.label ?? null }))
      : null,
    fields: t.fields,
  });
}

/** Fills merge fields for a contact (or none: contact tags use their fallbacks), like snippets do. */
async function mergeFiller(tx: UserTx, scope: Scope, contactId: string | null, now?: Date) {
  const [account] = await tx
    .select({ name: subAccounts.name, agencyName: agencies.name, timezone: subAccounts.timezone, phone: subAccounts.businessPhone, address: subAccounts.businessAddress })
    .from(subAccounts)
    .innerJoin(agencies, eq(agencies.id, subAccounts.agencyId))
    .where(eq(subAccounts.id, scope.subAccountId));
  const [me] = await tx.select({ fullName: profiles.fullName, email: profiles.email }).from(profiles).where(eq(profiles.id, scope.userId));
  const contact = contactId ? await getContact(tx, scope.subAccountId, contactId) : null;
  const ctx = buildMergeContext({
    contact,
    contactFields: contact ? await listCustomFields(tx, scope.subAccountId) : [],
    values: await listCustomValues(tx, scope.subAccountId),
    locationName: account?.name,
    locationPhone: account?.phone,
    locationAddress: account?.address,
    agencyName: account?.agencyName,
  });
  const fullName = me?.fullName?.trim() || "";
  ctx.user = { name: fullName, first_name: fullName.split(/\s+/)[0] ?? "", email: me?.email ?? "" };
  ctx.timeZone = account?.timezone;
  if (now) ctx.now = now;
  return (text: string) => (text.includes("{{") ? renderTemplate(text, ctx) : text);
}
