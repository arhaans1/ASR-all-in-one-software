import { billingDocumentTemplates, billingDocuments, billingRecurringInvoices, contacts, type DocumentLine, type UserTx } from "@asr/db";
import { and, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { contactBilling } from "./billing-details";
import { clientOriginsForRun } from "./client-origin";
import { contactDisplayName } from "./contacts";
import { deliverDocumentMessage, type DocumentMailDeps } from "./document-pdf";
import { accountMergeDetails, buildMergeContext, renderTemplate, type AccountMergeDetails, type CustomValue } from "./custom-values";
import { todayInIndia } from "./document-math";
import { documentClientFrom, documentLink } from "./documents";
import { isPermissionDenied, UserFacingError } from "./errors";
import { formatMoney } from "./payments";
import type { EmailPresentation } from "./email-layout";
import { appOrigin } from "./trigger-links";

/**
 * Recurring invoices (docs/DOCUMENTS.md "Recurring invoices"), like GoHighLevel's: an invoice template sent to one
 * client every week, month or year (every 1 to 12 of them), until stopped or after a number of invoices. The jobs tick
 * makes each invoice on its date from 9 am in the account's time zone, from the template as it is then (merge fields
 * filled for the client), numbered from the account's series, and emails it with its link to pay (or leaves it as a
 * draft to check and send). Row-level security: payments users read them; payments.manage writes them; only the tick
 * (app_service) makes the invoices.
 */

type Scope = { agencyId: string; subAccountId: string; userId: string };

export const RECURRING_UNITS = ["week", "month", "year"] as const;
export type RecurringUnit = (typeof RECURRING_UNITS)[number];

const NO_PERMISSION = "You need permission to manage payments to do that.";
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Pick the first invoice's date");

export const recurringInvoiceInput = z.object({
  templateId: z.uuid("Pick an invoice template"),
  contactId: z.uuid("Pick the client"),
  every: z.coerce.number().int().min(1, "Every 1 to 12").max(12, "Every 1 to 12").default(1),
  unit: z.enum(RECURRING_UNITS).default("month"),
  startOn: isoDate,
  maxCount: z.coerce.number().int().min(1, "Stop after 1 to 120 invoices").max(120, "Stop after 1 to 120 invoices").nullish().transform((v) => v ?? null),
  autoSend: z.boolean().default(true),
});
export type RecurringInvoiceInput = z.input<typeof recurringInvoiceInput>;

function friendly(error: unknown): never {
  const cause = (error as { cause?: { code?: string; message?: string } }).cause ?? (error as { code?: string; message?: string });
  if (isPermissionDenied(error)) throw new UserFacingError(NO_PERMISSION);
  if (cause?.code === "22023" && cause.message?.includes("template")) throw new UserFacingError("Pick an invoice template.");
  if (cause?.code === "22023" && cause.message?.includes("past")) throw new UserFacingError("The first invoice can't be in the past.");
  if (cause?.code === "23503") throw new UserFacingError("That template or contact is gone.");
  if (cause?.code === "23514") throw new UserFacingError("Check the schedule: every 1 to 12 weeks, months or years, stopping after 1 to 120 invoices.");
  throw error;
}

const UNIT_LABEL: Record<RecurringUnit, [string, string]> = { week: ["week", "weeks"], month: ["month", "months"], year: ["year", "years"] };
/** "Every month", "Every 3 months". */
export const recurringLabel = (every: number, unit: RecurringUnit) => (every === 1 ? `Every ${UNIT_LABEL[unit][0]}` : `Every ${every} ${UNIT_LABEL[unit][1]}`);

/** The account's recurring invoices, newest first, with their template, client and last invoice. */
export async function listRecurringInvoices(tx: UserTx, subAccountId: string, opts: { contactId?: string } = {}) {
  const where = [eq(billingRecurringInvoices.subAccountId, subAccountId)];
  if (opts.contactId) where.push(eq(billingRecurringInvoices.contactId, opts.contactId));
  const rows = await tx
    .select({
      r: billingRecurringInvoices,
      templateName: billingDocumentTemplates.name,
      contact: { firstName: contacts.firstName, lastName: contacts.lastName, email: contacts.email, phone: contacts.phone },
      lastNumber: billingDocuments.number,
    })
    .from(billingRecurringInvoices)
    .innerJoin(billingDocumentTemplates, eq(billingDocumentTemplates.id, billingRecurringInvoices.templateId))
    .innerJoin(contacts, eq(contacts.id, billingRecurringInvoices.contactId))
    .leftJoin(billingDocuments, eq(billingDocuments.id, billingRecurringInvoices.lastDocumentId))
    .where(and(...where))
    .orderBy(desc(billingRecurringInvoices.createdAt));
  return rows.map(({ r, templateName, contact, lastNumber }) => ({
    ...r,
    unit: r.unit as RecurringUnit,
    status: r.status as "active" | "paused" | "ended",
    templateName,
    contactName: contactDisplayName(contact),
    lastNumber,
  }));
}
export type RecurringInvoiceRow = Awaited<ReturnType<typeof listRecurringInvoices>>[number];

export async function getRecurringInvoice(tx: UserTx, subAccountId: string, id: string) {
  const [row] = await tx
    .select()
    .from(billingRecurringInvoices)
    .where(and(eq(billingRecurringInvoices.subAccountId, subAccountId), eq(billingRecurringInvoices.id, id)));
  return row ?? null;
}

async function clientFor(tx: UserTx, subAccountId: string, contactId: string) {
  const b = await contactBilling(tx, subAccountId, contactId);
  if (!b) throw new UserFacingError("Contact not found.");
  return { contactId: b.contactId, companyId: b.companyId, client: documentClientFrom(b) };
}

/** The series' first date on or after `from` (the nth invoice's date is the first one plus n periods). */
async function nextDate(tx: UserTx, r: { startOn: string; every: number; unit: string }, from: string) {
  const [row] = await tx.execute<{ d: string | null }>(sql`
    select min(x.d)::text as d from generate_series(0, 2000) k
    cross join lateral (select app.recurring_invoice_date(${r.startOn}::date, ${r.every}::int, ${r.unit}::text, k) as d) x
    where x.d >= ${from}::date`);
  return row?.d ?? r.startOn;
}

/** The first date a resumed or changed series can use: today, and after its last invoice's date. */
async function earliest(tx: UserTx, lastDocumentId: string | null) {
  const today = todayInIndia();
  if (!lastDocumentId) return today;
  const [last] = await tx.select({ issueDate: billingDocuments.issueDate }).from(billingDocuments).where(eq(billingDocuments.id, lastDocumentId));
  if (!last) return today;
  const after = new Date(Date.parse(`${last.issueDate}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  return after > today ? after : today;
}

/** Starts sending an invoice template to a contact on a schedule. The client's details come from the contact. */
export async function createRecurringInvoice(tx: UserTx, scope: Scope, input: RecurringInvoiceInput): Promise<string> {
  const data = recurringInvoiceInput.parse(input);
  if (data.startOn < todayInIndia()) throw new UserFacingError("The first invoice can't be in the past.");
  const c = await clientFor(tx, scope.subAccountId, data.contactId);
  try {
    const [row] = await tx
      .insert(billingRecurringInvoices)
      .values({
        agencyId: scope.agencyId,
        subAccountId: scope.subAccountId,
        templateId: data.templateId,
        contactId: c.contactId,
        companyId: c.companyId,
        client: c.client,
        every: data.every,
        unit: data.unit,
        startOn: data.startOn,
        nextOn: data.startOn,
        maxCount: data.maxCount,
        autoSend: data.autoSend,
      })
      .returning({ id: billingRecurringInvoices.id });
    return row!.id;
  } catch (error) {
    friendly(error);
  }
}

/**
 * Changes the template, client, schedule or sending. The client's details are taken from the contact again. A changed
 * schedule's next invoice is its first date from today (after the last invoice). One that had made all its invoices
 * starts again when the number is raised.
 */
export async function updateRecurringInvoice(tx: UserTx, subAccountId: string, id: string, input: RecurringInvoiceInput) {
  const data = recurringInvoiceInput.parse(input);
  const old = await getRecurringInvoice(tx, subAccountId, id);
  if (!old) throw new UserFacingError("That recurring invoice is gone.");
  const scheduleChanged = old.startOn !== data.startOn || old.every !== data.every || old.unit !== data.unit;
  if (old.startOn !== data.startOn && data.startOn < todayInIndia()) throw new UserFacingError("The first invoice can't be in the past.");
  const c = await clientFor(tx, subAccountId, data.contactId);
  const reopened = old.status === "ended" && (data.maxCount === null || data.maxCount > old.count);
  const nextOn = scheduleChanged || reopened ? await nextDate(tx, data, await earliest(tx, old.lastDocumentId)) : old.nextOn;
  try {
    await tx
      .update(billingRecurringInvoices)
      .set({
        templateId: data.templateId,
        contactId: c.contactId,
        companyId: c.companyId,
        client: c.client,
        every: data.every,
        unit: data.unit,
        startOn: data.startOn,
        nextOn,
        maxCount: data.maxCount,
        autoSend: data.autoSend,
        ...(reopened ? { status: "active" } : {}),
      })
      .where(and(eq(billingRecurringInvoices.subAccountId, subAccountId), eq(billingRecurringInvoices.id, id)));
  } catch (error) {
    friendly(error);
  }
}

/** Pauses an active recurring invoice: nothing is made until it's resumed. */
export async function pauseRecurringInvoice(tx: UserTx, subAccountId: string, id: string) {
  const rows = await tx
    .update(billingRecurringInvoices)
    .set({ status: "paused" })
    .where(and(eq(billingRecurringInvoices.subAccountId, subAccountId), eq(billingRecurringInvoices.id, id), eq(billingRecurringInvoices.status, "active")))
    .returning({ id: billingRecurringInvoices.id })
    .catch(friendly);
  if (!rows.length) throw new UserFacingError("That recurring invoice isn't running.");
}

/** Resumes a paused one from its next date on or after today (missed dates are skipped, not made late). */
export async function resumeRecurringInvoice(tx: UserTx, subAccountId: string, id: string) {
  const r = await getRecurringInvoice(tx, subAccountId, id);
  if (!r) throw new UserFacingError("That recurring invoice is gone.");
  if (r.status === "ended") throw new UserFacingError("It has made all its invoices. Raise the number to send more.");
  if (r.status === "active") return;
  const nextOn = await nextDate(tx, r, await earliest(tx, r.lastDocumentId));
  await tx
    .update(billingRecurringInvoices)
    .set({ status: "active", nextOn, lastError: null })
    .where(and(eq(billingRecurringInvoices.subAccountId, subAccountId), eq(billingRecurringInvoices.id, id)))
    .catch(friendly);
}

/** Stops and removes it. The invoices it made stay. */
export async function deleteRecurringInvoice(tx: UserTx, subAccountId: string, id: string) {
  const rows = await tx
    .delete(billingRecurringInvoices)
    .where(and(eq(billingRecurringInvoices.subAccountId, subAccountId), eq(billingRecurringInvoices.id, id)))
    .returning({ id: billingRecurringInvoices.id })
    .catch(friendly);
  if (!rows.length) throw new UserFacingError("That recurring invoice is gone, or you need permission to manage payments.");
}

// ── The tick ──────────────────────────────────────────────────────────────────────────

type TemplateText = { title: string | null; lines: DocumentLine[]; body: string | null; notes: string | null; terms: string | null };
type DueRecurring = {
  id: string;
  sub_account_id: string;
  contact_id: string;
  next_on: string;
  auto_send: boolean;
  email: string | null;
  template: TemplateText;
  contact: { firstName: string | null; lastName: string | null; email: string | null; phone: string | null; companyName: string | null };
  custom_values: Record<string, string>;
  business: string;
  agency: string;
  timezone: string;
  /** Business phone and address (app.account_merge_details), added before making the invoice. */
  business_phone?: string | null;
  business_address?: string | null;
};
type Issued = { document_id: string | null; number: string; total: number; currency: string; due_date: string | null; sent: boolean };

/** The template's text with merge fields filled for the client, as of the invoice's date. */
export function fillRecurringTemplate(t: TemplateText, v: Pick<DueRecurring, "contact" | "custom_values" | "business" | "agency" | "timezone" | "next_on" | "business_phone" | "business_address">): TemplateText {
  const ctx = buildMergeContext({
    contact: { ...v.contact, customFields: {} },
    values: Object.entries(v.custom_values).map(([key, value]) => ({ id: key, key, name: key, value, folder: null }) satisfies CustomValue),
    locationName: v.business,
    locationPhone: v.business_phone,
    locationAddress: v.business_address,
    agencyName: v.agency,
    timeZone: v.timezone,
  });
  ctx.now = new Date(`${v.next_on}T12:00:00Z`);
  const fill = (s: string | null) => (s && s.includes("{{") ? renderTemplate(s, ctx) : s);
  return {
    title: fill(t.title),
    lines: t.lines.map((l) => ({ ...l, name: fill(l.name) || l.name, description: fill(l.description ?? null) })),
    body: fill(t.body),
    notes: fill(t.notes),
    terms: fill(t.terms),
  };
}

const longDate = (iso: string) => new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

/** "Invoice INV-12 from ASR Media": the email with each recurring invoice's link. */
export function recurringInvoiceEmail(d: { first_name: string | null; number: string; total: number; currency: string; due_date: string | null; business: string }, link: string) {
  const due = d.due_date ? `, due on ${longDate(d.due_date)}` : "";
  return {
    subject: `Invoice ${d.number} from ${d.business}`.slice(0, 200),
    body: `Hi ${d.first_name?.trim() || "there"},\n\nHere is invoice ${d.number} for ${formatMoney(d.total, d.currency)}${due}. You can see it and pay it here:\n${link}\n\nThank you,\n${d.business}`,
    presentation: {
      intro: `Hi ${d.first_name?.trim() || "there"},\n\nHere is your invoice.`,
      details: [
        { label: "Invoice no.", value: d.number },
        { label: "Amount due", value: formatMoney(d.total, d.currency), emphasize: true },
        ...(d.due_date ? [{ label: "Date", value: longDate(d.due_date) }] : []),
      ],
      button: { label: "Pay now", url: link },
      signoff: "Thanks,",
    } satisfies EmailPresentation,
  };
}

/**
 * The tick: makes the recurring invoices whose date has come, and emails the ones set to go automatically from the
 * account's own email (Do not disturb is respected). Each invoice is made once (the row is locked and its date
 * checked). One that can't be made (e.g. no GSTIN) pauses its recurring invoice with the reason.
 */
export async function runRecurringInvoices(run: <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>, opts: { limit?: number; deps?: DocumentMailDeps; origin?: string | null } = {}) {
  const appAddress = opts.origin ?? appOrigin();
  if (!appAddress) return { due: 0, made: 0, sent: 0 };
  // Each account's links open on its own working domain, else the app's address.
  const originsFor = clientOriginsForRun(run, appAddress);
  const due = await run((tx) =>
    tx.execute<DueRecurring>(sql`select id, sub_account_id, contact_id, next_on::text as next_on, auto_send, email, template, contact, custom_values, business, agency, timezone from app.recurring_invoices_due(${opts.limit ?? 25}::int)`),
  );
  let made = 0;
  let sent = 0;
  const accounts = await accountMergeDetails(run, due.map((r) => r.sub_account_id)).catch(() => new Map<string, AccountMergeDetails>());
  for (const r of due) {
    try {
      const doc = fillRecurringTemplate(r.template, { ...r, business_phone: accounts.get(r.sub_account_id)?.phone, business_address: accounts.get(r.sub_account_id)?.address });
      const origin = (await originsFor(r.sub_account_id)).links ?? appAddress;
      const result = await run(async (tx) => {
        const [d] = await tx.execute<Issued>(
          sql`select document_id, number, total, currency, due_date::text as due_date, sent from app.recurring_invoice_issue(${r.id}::uuid, ${r.next_on}::date, ${JSON.stringify(doc)}::jsonb)`,
        );
        if (!d?.document_id) return "skipped" as const;
        if (!d.sent || !r.email) return "made" as const;
        const email = recurringInvoiceEmail({ ...d, first_name: r.contact.firstName, business: r.business }, documentLink(origin, d.document_id));
        const [row] = await tx.execute<{ id: string | null }>(sql`select app.queue_system_email(${r.sub_account_id}::uuid, ${r.contact_id}::uuid, ${email.subject}, ${email.body}) as id`);
        if (!row?.id) return "made" as const;
        const status = await deliverDocumentMessage(tx, d.document_id, { messageId: row.id, subAccountId: r.sub_account_id, channel: "email", to: r.email, subject: email.subject, body: email.body, presentation: email.presentation }, opts.deps);
        return status === "sent" ? ("sent" as const) : ("made" as const);
      });
      if (result !== "skipped") made++;
      if (result === "sent") sent++;
    } catch (error) {
      // Our own checks (no GSTIN, no lines) say what to fix; anything else gets a plain reason.
      const cause = (error as { cause?: { code?: string; message?: string } }).cause;
      const reason = cause?.code === "22023" && cause.message ? cause.message : "The invoice couldn't be made. Check the template and the client, then resume.";
      console.error("recurring invoice failed", r.id, reason);
      await run((tx) => tx.execute(sql`select app.recurring_invoice_failed(${r.id}::uuid, ${r.next_on}::date, ${reason})`)).catch(() => {});
    }
  }
  return { due: due.length, made, sent };
}
