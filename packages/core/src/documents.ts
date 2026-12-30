import { brandKits, opportunities, billingDocumentPayments, billingDocumentReminders, billingDocumentSignReminders, billingDocumentSigners, billingDocuments, billingSettings, contacts, products, subAccounts, subscriptions, taxProfiles, type DocumentClient, type DocumentField, type DocumentFieldValues, type DocumentLine, type DocumentSeller, type UserTx } from "@asr/db";
import { and, asc, eq, gte, ilike, inArray, isNull, lte, or, sql } from "drizzle-orm";
import { createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { contactBilling } from "./billing-details";
import { clientOriginsForRun, clientPublicOrigin } from "./client-origin";
import { contactDisplayName } from "./contacts";
import { decryptSecret } from "./ai";
import { defaultDocumentStyle, DOCUMENT_STYLES, type DocumentStyle } from "./document-look";
import { filledDocument } from "./document-merge";
import { deliverDocumentMessage, type DocumentMailDeps } from "./document-pdf";
import { deliverMessage, openConversation, queueMessage, type QueuedMessage } from "./conversations";
import {
  applyChoices,
  CHOICE_KINDS,
  DOCUMENT_CURRENCIES,
  CONVERTS_TO,
  DOCUMENT_FIELD_TYPES,
  DOCUMENT_KINDS,
  KIND_LABEL,
  PAYMENT_METHODS,
  scheduleParts,
  type SchedulePart,
  type ScheduleItem,
  type DocumentKind,
  type DocumentRecurring,
  type DocumentStatus,
  type PaymentMethod,
  type LineChoice,
} from "./document-math";
import { isPermissionDenied, isUniqueViolation, UserFacingError } from "./errors";
import { GST_STATES } from "./gst-states";
import { isValidGstin } from "./gst";
import { createCheckout, createPayPalPlan, createRazorpayPlan, createRecurringCheckout, isRecurringProvider, ProviderError, type BillingInterval, type ProviderKey } from "./payment-providers";
import { gatewayCredentials, paymentWebhookUrl, payuStartUrl, popupUrls } from "./gateway-credentials";
import { checkoutBrand, fallbackUrl, resumePopup, retryRef, startPayment, type PopupRequest } from "./payment-popups";
import type { CheckoutPopup } from "./payment-provider-base";
import { formatMoney } from "./payments";
import type { EmailPresentation } from "./email-layout";
import { appOrigin } from "./trigger-links";
import { descNullsLast } from "./sql-order";

/**
 * Proposals, estimates (sales orders), contracts and invoices (docs/DOCUMENTS.md), like GoHighLevel's documents and
 * invoices. The team writes one for a contact (their billing details prefill the client), sends it by email or
 * WhatsApp; the client opens it on a signed link, accepts or signs it, and pays online or by bank transfer. A document
 * converts to the next kind with its lines and client. The database numbers documents, copies the seller from the
 * Business profile while a document is a draft, and works out the GST on each line.
 */

type Scope = { agencyId: string; subAccountId: string; userId: string };

const NO_PERMISSION = "You need permission to manage payments to do that.";
const SETTINGS_ONLY = "Only people who can change the account's settings can change document settings.";

function friendly(error: unknown): never {
  const cause = (error as { cause?: { code?: string; message?: string; constraint?: string } }).cause ?? (error as { code?: string; message?: string; constraint?: string });
  if (isUniqueViolation(error)) throw new UserFacingError("Another document of this kind already has that number.");
  if (isPermissionDenied(error)) throw new UserFacingError(NO_PERMISSION);
  if (cause?.code === "55000" && cause.message?.includes("someone has signed")) throw new UserFacingError("Someone has signed it, so it can't be changed now. If it needs changing, void it and make a new one.");
  if (cause?.code === "55000" && cause.message?.includes("fields can no longer")) throw new UserFacingError("The client has answered, so the fields can't be changed now.");
  if (cause?.code === "23514" && cause.constraint?.includes("fields")) throw new UserFacingError("Check the fields for the client: up to 20, each with a label up to 80 characters.");
  if (cause?.code === "55000" && cause.message?.includes("less than what")) throw new UserFacingError("The total can't be less than what's been paid. Remove a payment first.");
  if (cause?.code === "22023" && cause.message?.includes("payment schedule"))
    throw new UserFacingError("Check the payment schedule: two to twelve parts that add up to 100%, with their dates in order.");
  if (cause?.code === "P0001" && cause.message) throw new UserFacingError(`${cause.message.charAt(0).toUpperCase()}${cause.message.slice(1)}.`);
  if (cause?.code === "55000") throw new UserFacingError("This document was accepted, signed, paid or voided, so it can't be changed. Convert it or make a new one.");
  if (cause?.code === "22023") throw new UserFacingError("Check the lines: each needs a name, a quantity above 0 and a price.");
  if (cause?.code === "23514") throw new UserFacingError("Check the details: something is too long or not in the right format.");
  throw error;
}

// ── Settings ──────────────────────────────────────────────────────────────────────────

const optional = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((v) => v || null);

/** A GST invoice number: up to 16 characters, letters, numbers, "-" and "/" (CGST Rule 46). */
export const GST_INVOICE_NUMBER = /^[A-Za-z0-9/-]{1,16}$/;
const GST_NUMBER_ERROR = "A GST invoice number can have up to 16 characters: letters, numbers, - and /.";

const prefix = z
  .string()
  .trim()
  .max(10, "Prefixes are up to 10 characters")
  .regex(/^[A-Za-z0-9/-]*$/, "Use letters, numbers, - and / in prefixes (GST invoice numbers allow only these)");
const next = z.coerce.number().int().min(1, "Start from 1 or more").max(99_999_999);

const savedImage = optional(1000).refine((v) => !v || /^https:\/\//i.test(v), "The image must be an https:// address");

/** What new proposals and contracts say under their title. */
export const DEFAULT_SUBTITLE = "for {{contact.name}}";

/** How a document looks (docs/DOCUMENTS.md "Styles"). Blank: the account's default, or the Brand Kit's colour there. */
export const documentLookInput = {
  style: z
    .enum(["", ...DOCUMENT_STYLES], "Pick a style: editorial or classic")
    .nullish()
    .transform((v): DocumentStyle | null => v || null),
  accentColor: z
    .string()
    .trim()
    .nullish()
    .transform((v) => (v ? `#${v.toLowerCase().replace(/^#/, "").replace(/^([0-9a-f])([0-9a-f])([0-9a-f])$/, "$1$1$2$2$3$3")}` : null))
    .refine((v) => !v || /^#[0-9a-f]{6}$/.test(v), "A colour looks like #D45B43"),
  subtitle: optional(200),
  headerLocation: optional(100),
};

export const billingSettingsInput = z.object({
  ...documentLookInput,
  subtitle: z
    .string()
    .trim()
    .max(200)
    .nullish()
    .transform((v) => (v === undefined ? DEFAULT_SUBTITLE : v || null)),
  bankAccountName: optional(200),
  bankAccountNumber: optional(40).refine((v) => !v || /^[0-9A-Za-z ]{4,40}$/.test(v), "Enter the account number"),
  bankIfsc: optional(11)
    .transform((v) => v?.toUpperCase() ?? null)
    .refine((v) => !v || /^[A-Z]{4}0[A-Z0-9]{6}$/.test(v), "An IFSC looks like HDFC0001234"),
  bankName: optional(200),
  bankBranch: optional(200),
  upiId: optional(100).refine((v) => !v || /^[\w.-]{2,}@[\w.-]{2,}$/.test(v), "A UPI ID looks like name@bank"),
  paymentNote: optional(1000),
  defaultTerms: optional(20000),
  defaultContract: optional(50000),
  proposalPrefix: prefix.default("PRO-"),
  proposalNext: next.default(1),
  estimatePrefix: prefix.default("EST-"),
  estimateNext: next.default(1),
  contractPrefix: prefix.default("AGR-"),
  contractNext: next.default(1),
  invoicePrefix: prefix.default("INV-"),
  invoiceNext: next.default(1),
  nonGstPrefix: prefix.default("BILL-"),
  nonGstNext: next.default(1),
  numberPadding: z.coerce.number().int().min(0).max(6).default(0),
  /** Email clients about unpaid invoices around the due date (docs/DOCUMENTS.md "Payment reminders"). */
  remindersEnabled: z.boolean().default(false),
  /** Days from the due date: -3 is three days before, 0 the due date, 7 a week after. */
  reminderDays: z
    .array(z.coerce.number().int())
    .default([-3, 0, 3, 7])
    .transform((d) => [...new Set(d)].sort((a, b) => a - b))
    .refine((d) => d.length >= 1, "Pick at least one day to send reminders on")
    .refine((d) => d.every((x) => (REMINDER_DAYS as readonly number[]).includes(x)), "Pick the reminder days from the list"),
  /** Email whoever hasn't answered a proposal, estimate or contract yet (docs/DOCUMENTS.md "Reminders to sign"). */
  signRemindersEnabled: z.boolean().default(false),
  /** Days between reminders, the first that many days after it was sent. */
  signReminderEvery: z.coerce.number().int().min(1, "Remind every 1 to 14 days").max(14, "Remind every 1 to 14 days").default(3),
  /** Reminders per person at most. */
  signReminderMax: z.coerce.number().int().min(1, "Send 1 to 5 reminders").max(5, "Send 1 to 5 reminders").default(3),
  /** Contracts and proposals: the business's saved signature and stamp (https images), and who signs for it. */
  signatureImageUrl: savedImage,
  stampImageUrl: savedImage,
  defaultSignerName: optional(120),
}).superRefine((s, ctx) => {
  const number = `${s.invoicePrefix}${String(s.invoiceNext).padStart(s.numberPadding, "0")}`;
  if (number.length > 16)
    ctx.addIssue({
      code: "custom",
      path: ["invoicePrefix"],
      message: `GST invoice numbers can have up to 16 characters, and the next one (${number}) would have ${number.length}. Shorten the GST invoice prefix or the minimum digits.`,
    });
});
/** The days payment reminders can go out on, relative to the due date. */
export const REMINDER_DAYS = [-7, -3, -1, 0, 1, 3, 7, 14, 30] as const;

/** "3 days before", "on the due date", "1 day after". */
export function reminderDayLabel(offset: number) {
  if (offset === 0) return "on the due date";
  const n = Math.abs(offset);
  return `${n} day${n === 1 ? "" : "s"} ${offset < 0 ? "before" : "after"}`;
}

export type BillingSettings = z.infer<typeof billingSettingsInput> & { saved: boolean };

/** The account's document settings (the defaults until saved). */
export async function getBillingSettings(tx: UserTx, subAccountId: string): Promise<BillingSettings> {
  const [row] = await tx.select().from(billingSettings).where(eq(billingSettings.subAccountId, subAccountId));
  if (!row) return { ...billingSettingsInput.parse({}), saved: false };
  const { subAccountId: _s, agencyId: _a, createdAt: _c, updatedAt: _u, ...rest } = row;
  return { ...rest, style: rest.style as DocumentStyle | null, saved: true };
}

export async function saveBillingSettings(tx: UserTx, scope: Omit<Scope, "userId">, input: z.input<typeof billingSettingsInput>) {
  const data = billingSettingsInput.parse(input);
  try {
    await tx
      .insert(billingSettings)
      .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, ...data })
      .onConflictDoUpdate({ target: billingSettings.subAccountId, set: data });
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError(SETTINGS_ONLY);
    friendly(error);
  }
}

/**
 * Saves (or removes, with null) the business's signature or stamp image. Contracts and proposals already sent keep the one they were
 * sent with, so the old file stays in storage.
 */
export async function setDocumentImage(tx: UserTx, scope: Omit<Scope, "userId">, which: "signature" | "stamp", url: string | null) {
  const value = savedImage.parse(url);
  const field = which === "signature" ? { signatureImageUrl: value } : { stampImageUrl: value };
  try {
    await tx.insert(billingSettings).values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, ...field }).onConflictDoUpdate({ target: billingSettings.subAccountId, set: field });
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError(SETTINGS_ONLY);
    throw error;
  }
}

/** "INV-34": the number the next document of a kind will get (numbers already used by hand are skipped when it's taken). */
export function nextNumber(s: BillingSettings, kind: DocumentKind, gstMode: "gst" | "non_gst") {
  const [p, n] =
    kind === "invoice" && gstMode === "non_gst"
      ? [s.nonGstPrefix, s.nonGstNext]
      : ({ proposal: [s.proposalPrefix, s.proposalNext], estimate: [s.estimatePrefix, s.estimateNext], contract: [s.contractPrefix, s.contractNext], invoice: [s.invoicePrefix, s.invoiceNext] } as const)[kind];
  return `${p}${String(n).padStart(s.numberPadding, "0")}`;
}

// ── Documents ─────────────────────────────────────────────────────────────────────────

const clientInput = z.object({
  name: optional(200),
  companyName: optional(200),
  email: optional(200).refine((v) => !v || z.email().safeParse(v).success, "Enter a valid email"),
  phone: optional(40),
  gstin: z
    .string()
    .nullish()
    .transform((v) => v?.replace(/\s/g, "").toUpperCase() || null)
    .refine((v) => !v || isValidGstin(v), "That GSTIN doesn't look right"),
  pan: z
    .string()
    .nullish()
    .transform((v) => v?.trim().toUpperCase() || null)
    .refine((v) => !v || /^[A-Z]{5}[0-9]{4}[A-Z]$/.test(v), "A PAN looks like ABCDE1234F"),
  address: optional(500),
  stateCode: z
    .string()
    .nullish()
    .transform((v) => v?.trim() || null)
    .refine((v) => !v || Boolean(GST_STATES[v]), "Pick a state"),
});

export const lineInput = z.object({
  productId: z.uuid().nullish().transform((v) => v ?? null),
  name: z.string().trim().min(1, "Each line needs a name").max(200),
  description: optional(2000),
  hsnSac: optional(8).refine((v) => !v || /^[0-9]{4,8}$/.test(v), "HSN/SAC is 4 to 8 digits"),
  qty: z.coerce.number().positive("Quantity must be more than 0").max(1_000_000),
  /** Before GST, in paise. */
  unitPrice: z.coerce.number().int().min(0).max(100_000_000_000),
  rate: z.coerce.number().int().min(0).max(40),
  /** Proposals and estimates: the client ticks it or not ("selected": ticked to start); unticked, it isn't in the totals. */
  optional: z.boolean().optional(),
  selected: z.boolean().optional(),
  /** Proposals and estimates: the client picks the quantity, from 1 to maxQty (1000 when unset). */
  qtyEditable: z.boolean().optional(),
  maxQty: z.coerce.number().int("The most a client can pick is a whole number").min(1).max(1_000_000).nullish(),
})
  .refine((l) => !l.qtyEditable || l.maxQty == null || l.qty <= l.maxQty, "The quantity is more than the most the client can pick")
  .transform(({ optional, selected, qtyEditable, maxQty, ...l }) => ({
    ...l,
    ...(optional ? { optional: true, selected: Boolean(selected) } : {}),
    ...(qtyEditable ? { qtyEditable: true, maxQty: maxQty ?? null } : {}),
  }));
export type DocumentLineInput = z.input<typeof lineInput>;

const date = z
  .string()
  .nullish()
  .transform((v) => v?.trim() || null)
  .refine((v) => !v || /^\d{4}-\d{2}-\d{2}$/.test(v), "Pick a date");

/** An invoice's payment schedule: 2 to 12 parts (percent of the total, due by a date), adding up to 100%, dates in order. */
export const paymentScheduleInput = z
  .array(
    z.object({
      percent: z.coerce.number().gt(0, "Each part needs a share above 0%").lt(100).multipleOf(0.01),
      dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Each part needs a due date"),
      label: optional(60),
    }),
  )
  .min(2, "A schedule has at least two parts")
  .max(12, "Up to 12 parts")
  .superRefine((parts, ctx) => {
    const total = Math.round(parts.reduce((a, p) => a + p.percent, 0) * 100) / 100;
    if (total !== 100) ctx.addIssue({ code: "custom", message: `The parts add up to ${total}%; they need to add up to 100%.` });
    if (parts.some((p, i) => i > 0 && p.dueDate < parts[i - 1]!.dueDate)) ctx.addIssue({ code: "custom", message: "Put the parts in order of their due dates." });
  });

/** Fields for the client (docs/DOCUMENTS.md "Fields for the client"): up to 20; a field without an id gets one. */
export const documentFieldsInput = z
  .array(
    z.object({
      id: z.string().regex(/^[a-z0-9]{1,12}$/).optional(),
      label: z.string().trim().min(1, "Give each field a label").max(80, "Field labels: up to 80 characters"),
      type: z.enum(DOCUMENT_FIELD_TYPES),
      required: z.boolean().default(false),
    }),
  )
  .max(20, "Up to 20 fields")
  .transform((fs): DocumentField[] => {
    const seen = new Set<string>();
    return fs.map((f) => {
      let id = f.id && !seen.has(f.id) ? f.id : "";
      while (!id || seen.has(id)) id = randomBytes(4).toString("hex");
      seen.add(id);
      return { id, label: f.label, type: f.type, required: f.required };
    });
  });

export const documentInput = z.object({
  title: optional(200),
  /** The line under the title ("for {{contact.name}}"), and how this document looks when it differs from the account's. */
  subtitle: documentLookInput.subtitle.optional(),
  style: documentLookInput.style.optional(),
  accentColor: documentLookInput.accentColor.optional(),
  headerLocation: documentLookInput.headerLocation.optional(),
  number: z.string().trim().max(30).optional(),
  client: clientInput.optional(),
  gstMode: z.enum(["gst", "non_gst"]).optional(),
  /** What its amounts are in (default INR). Prices are never converted: the client pays exactly these numbers in it. */
  currency: z.enum(DOCUMENT_CURRENCIES).optional(),
  placeOfSupply: z
    .string()
    .nullish()
    .transform((v) => (v === undefined ? undefined : v?.trim() || null))
    .refine((v) => !v || Boolean(GST_STATES[v]), "Pick a state"),
  issueDate: date.optional(),
  dueDate: date.optional(),
  lines: z.array(lineInput).max(100, "Up to 100 lines").optional(),
  body: optional(50000).optional(),
  notes: optional(5000).optional(),
  terms: optional(20000).optional(),
  showBankDetails: z.boolean().optional(),
  paymentLink: z.boolean().optional(),
  requiresSignature: z.boolean().optional(),
  /** Someone in the account signs it too, in the app, once it's out (needs requiresSignature). */
  countersign: z.boolean().optional(),
  /** Proposals, estimates and contracts: fields the client fills in when answering. */
  fields: documentFieldsInput.optional(),
  /** Invoices: parts of the total due by dates (null: paid in one go). */
  paymentSchedule: paymentScheduleInput.nullish(),
  /** Invoices: send the account's payment reminders for this one. */
  reminders: z.boolean().optional(),
});
export type DocumentInput = z.input<typeof documentInput>;

export type DocumentRow = typeof billingDocuments.$inferSelect;

/** The account's documents, newest first (a kind, a contact, a deal, a status, dates (the date on the document), or a search on number, title and client). */
export async function listDocuments(tx: UserTx, subAccountId: string, opts: { kind?: DocumentKind; contactId?: string; dealId?: string; status?: DocumentStatus; q?: string; issued?: { from?: string; to?: string }; limit?: number } = {}) {
  const where = [eq(billingDocuments.subAccountId, subAccountId)];
  if (opts.kind) where.push(eq(billingDocuments.kind, opts.kind));
  if (opts.contactId) where.push(eq(billingDocuments.contactId, opts.contactId));
  // A deal's own documents, and its contact's that aren't for any deal.
  if (opts.dealId)
    where.push(
      or(
        eq(billingDocuments.dealId, opts.dealId),
        and(isNull(billingDocuments.dealId), sql`${billingDocuments.contactId} = (select o.contact_id from public.opportunities o where o.id = ${opts.dealId}::uuid and o.sub_account_id = ${subAccountId}::uuid)`),
      )!,
    );
  if (opts.status) where.push(eq(billingDocuments.status, opts.status));
  if (opts.issued?.from) where.push(gte(billingDocuments.issueDate, opts.issued.from));
  if (opts.issued?.to) where.push(lte(billingDocuments.issueDate, opts.issued.to));
  const q = opts.q?.trim().replace(/[%_\\]/g, (c) => `\\${c}`);
  if (q) where.push(or(ilike(billingDocuments.number, `%${q}%`), ilike(billingDocuments.title, `%${q}%`), sql`${billingDocuments.client} ->> 'name' ilike ${`%${q}%`}`, sql`${billingDocuments.client} ->> 'companyName' ilike ${`%${q}%`}`)!);
  return tx
    .select({
      id: billingDocuments.id,
      kind: billingDocuments.kind,
      number: billingDocuments.number,
      title: billingDocuments.title,
      status: billingDocuments.status,
      contactId: billingDocuments.contactId,
      dealId: billingDocuments.dealId,
      client: billingDocuments.client,
      gstMode: billingDocuments.gstMode,
      currency: billingDocuments.currency,
      total: billingDocuments.total,
      issueDate: billingDocuments.issueDate,
      dueDate: billingDocuments.dueDate,
      paidAt: billingDocuments.paidAt,
      /** Paid so far through payments in parts (invoices). */
      amountPaid: sql<number>`(select coalesce(sum(p.amount), 0)::int from public.billing_document_payments p where p.document_id = ${billingDocuments.id})`,
      paymentSchedule: billingDocuments.paymentSchedule,
      createdAt: billingDocuments.createdAt,
    })
    .from(billingDocuments)
    .where(and(...where))
    .orderBy(descNullsLast(billingDocuments.createdAt))
    .limit(Math.min(opts.limit ?? 200, 500));
}

/** One document, with what it came from and what was made from it. */
export async function getDocument(tx: UserTx, subAccountId: string, id: string) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const [doc] = await tx.select().from(billingDocuments).where(and(eq(billingDocuments.subAccountId, subAccountId), eq(billingDocuments.id, id)));
  if (!doc) return null;
  const related = await tx
    .select({ id: billingDocuments.id, kind: billingDocuments.kind, number: billingDocuments.number, status: billingDocuments.status, sourceDocumentId: billingDocuments.sourceDocumentId })
    .from(billingDocuments)
    .where(and(eq(billingDocuments.subAccountId, subAccountId), or(eq(billingDocuments.sourceDocumentId, doc.id), doc.sourceDocumentId ? eq(billingDocuments.id, doc.sourceDocumentId) : sql`false`)));
  const payments = doc.kind === "invoice" ? await listDocumentPayments(tx, doc.id) : [];
  const remindersSent =
    doc.kind === "invoice"
      ? await tx
          .select({ id: billingDocumentReminders.id, dueDate: billingDocumentReminders.dueDate, offsetDays: billingDocumentReminders.offsetDays, amount: billingDocumentReminders.amount, sentAt: billingDocumentReminders.sentAt })
          .from(billingDocumentReminders)
          .where(eq(billingDocumentReminders.documentId, doc.id))
          .orderBy(asc(billingDocumentReminders.sentAt))
      : [];
  const amountPaid = doc.paidAt ? (doc.paidAmount ?? doc.total) : payments.reduce((a, p) => a + p.amount, 0);
  const [look] = await tx
    .select({ style: billingSettings.style, accentColor: billingSettings.accentColor, headerLocation: billingSettings.headerLocation })
    .from(billingSettings)
    .where(eq(billingSettings.subAccountId, subAccountId));
  const [brand] = await tx.select({ colors: brandKits.colors }).from(brandKits).where(eq(brandKits.subAccountId, subAccountId));
  return {
    ...doc,
    seller: await currentSeller(tx, doc),
    // As shown (app.document_json does the same for the client): the document's own, then the account's.
    style: (doc.style ?? look?.style ?? defaultDocumentStyle(doc.kind as DocumentKind)) as DocumentStyle,
    accentColor: doc.accentColor ?? look?.accentColor ?? brand?.colors[0] ?? null,
    headerLocation: doc.headerLocation ?? look?.headerLocation ?? null,
    /** What's set on this document itself; null follows Document settings. */
    look: { style: doc.style as DocumentStyle | null, accentColor: doc.accentColor, headerLocation: doc.headerLocation },
    source: related.find((r) => r.id === doc.sourceDocumentId) ?? null,
    derived: related.filter((r) => r.sourceDocumentId === doc.id),
    payments,
    /** Payment reminders emailed so far (oldest first). */
    remindersSent,
    amountPaid,
    schedule: scheduleParts(doc.total, doc.paymentSchedule, amountPaid),
  };
}

/**
 * The seller as shown (app.document_json does the same for the client): the logo of today on drafts and on documents sent
 * before it was copied, and a draft agreement's or proposal's saved signature and stamp of today.
 */
async function currentSeller(tx: UserTx, doc: DocumentRow): Promise<DocumentSeller> {
  const seller = doc.seller as DocumentSeller;
  const draft = doc.status === "draft";
  if (!draft && seller.logoUrl) return seller;
  const [tp] = await tx.select({ logoUrl: taxProfiles.logoUrl }).from(taxProfiles).where(eq(taxProfiles.subAccountId, doc.subAccountId));
  const out = { ...seller, logoUrl: tp?.logoUrl ?? null };
  if (!draft || (doc.kind !== "contract" && doc.kind !== "proposal")) return out;
  const [b] = await tx
    .select({ signatureUrl: billingSettings.signatureImageUrl, stampUrl: billingSettings.stampImageUrl, signerName: billingSettings.defaultSignerName })
    .from(billingSettings)
    .where(eq(billingSettings.subAccountId, doc.subAccountId));
  return { ...out, ...b };
}

/** An invoice's payments, oldest first (docs/DOCUMENTS.md "Partial payments and schedules"). */
export async function listDocumentPayments(tx: UserTx, documentId: string) {
  return tx
    .select({
      id: billingDocumentPayments.id,
      amount: billingDocumentPayments.amount,
      method: billingDocumentPayments.method,
      reference: billingDocumentPayments.reference,
      paidAt: billingDocumentPayments.paidAt,
      online: sql<boolean>`${billingDocumentPayments.orderId} is not null`,
    })
    .from(billingDocumentPayments)
    .where(eq(billingDocumentPayments.documentId, documentId))
    .orderBy(asc(billingDocumentPayments.paidAt), asc(billingDocumentPayments.createdAt));
}

export function documentClientFrom(b: Awaited<ReturnType<typeof contactBilling>>): DocumentClient {
  if (!b) return {};
  return { name: b.name, companyName: b.companyName, email: b.email, phone: b.phone, gstin: b.gstin, pan: b.pan, address: b.address, stateCode: b.stateCode };
}

/** The line a product starts with: its price before GST (an inclusive price is worked back) and the account's GST rate. */
export async function productLines(tx: UserTx, subAccountId: string, productIds: string[]): Promise<DocumentLineInput[]> {
  if (!productIds.length) return [];
  const [tp] = await tx.select({ rate: taxProfiles.gstRate, hsn: taxProfiles.hsnSac }).from(taxProfiles).where(eq(taxProfiles.subAccountId, subAccountId));
  const rows = await tx.select().from(products).where(and(eq(products.subAccountId, subAccountId), inArray(products.id, productIds)));
  return productIds.flatMap((id) => {
    const p = rows.find((r) => r.id === id);
    if (!p) return [];
    const rate = p.gstApplicable ? (tp?.rate ?? 18) : 0;
    const unitPrice = p.gstApplicable && p.gstInclusive && rate ? Math.round((p.amount * 100) / (100 + rate)) : p.amount;
    return [{ productId: p.id, name: p.name, description: p.description, hsnSac: p.hsnSac ?? tp?.hsn ?? null, qty: 1, unitPrice, rate }];
  });
}

/**
 * Adds a draft for a contact (or nobody yet). The client comes from the contact and their company, a contract starts
 * with the account's agreement text, and terms with the default terms. With a deal it's for
 * that deal, and its contact when none is given. Returns the new document's id.
 */
export async function createDocument(
  tx: UserTx,
  scope: Scope,
  input: DocumentInput & { kind: DocumentKind; contactId?: string | null; dealId?: string | null; /** Start with the deal's name and value as a line. */ dealValueLine?: boolean; productIds?: string[] },
): Promise<string> {
  const kind = z.enum(DOCUMENT_KINDS).parse(input.kind);
  const data = documentInput.parse(input);
  const settings = await getBillingSettings(tx, scope.subAccountId);
  let contactId: string | null = null;
  let companyId: string | null = null;
  let client: DocumentClient = data.client ?? {};
  const deal = input.dealId ? await dealFor(tx, scope.subAccountId, input.dealId) : null;
  if (deal && input.contactId && input.contactId !== deal.contactId) throw new UserFacingError("That deal belongs to another contact.");
  const clientContact = input.contactId || deal?.contactId;
  if (clientContact) {
    const b = await contactBilling(tx, scope.subAccountId, clientContact);
    if (!b) throw new UserFacingError("Contact not found.");
    contactId = b.contactId;
    companyId = b.companyId;
    client = { ...documentClientFrom(b), ...Object.fromEntries(Object.entries(data.client ?? {}).filter(([, v]) => v)) };
  }
  if (kind === "invoice" && (data.gstMode ?? "gst") === "gst" && data.number && !GST_INVOICE_NUMBER.test(data.number)) throw new UserFacingError(GST_NUMBER_ERROR);
  const lines = data.lines ?? (await productLines(tx, scope.subAccountId, input.productIds ?? []));
  if (deal && input.dealValueLine && !lines.length && deal.currency === "INR" && Number(deal.value) > 0) {
    const rate = (data.gstMode ?? "gst") === "gst" ? ((await tx.select({ rate: taxProfiles.gstRate }).from(taxProfiles).where(eq(taxProfiles.subAccountId, scope.subAccountId)))[0]?.rate ?? 18) : 0;
    lines.push({ name: deal.title.slice(0, 200), qty: 1, unitPrice: Math.round(Number(deal.value) * 100), rate });
  }
  // A title that already names the client needs no "for …" under it.
  const named = [client.name, client.companyName, "{{contact."].some((n) => n && data.title?.toLowerCase().includes(n.toLowerCase()));
  const subtitle = data.subtitle !== undefined ? data.subtitle : (kind === "proposal" || kind === "contract") && !named ? settings.subtitle : null;
  try {
    const [row] = await tx
      .insert(billingDocuments)
      .values({
        agencyId: scope.agencyId,
        subAccountId: scope.subAccountId,
        kind,
        number: data.number ?? "",
        title: data.title ?? null,
        subtitle,
        style: data.style ?? null,
        accentColor: data.accentColor ?? null,
        headerLocation: data.headerLocation ?? null,
        contactId,
        companyId,
        dealId: deal?.id ?? null,
        client,
        gstMode: data.gstMode ?? "gst",
        currency: data.currency ?? "INR",
        placeOfSupply: data.placeOfSupply ?? null,
        issueDate: data.issueDate ?? undefined,
        dueDate: data.dueDate ?? null,
        lines: lines.map((l) => lineInput.parse(l)) as unknown as DocumentLine[],
        body: data.body ?? (kind === "contract" ? settings.defaultContract : null),
        notes: data.notes ?? null,
        terms: data.terms ?? settings.defaultTerms,
        showBankDetails: data.showBankDetails ?? true,
        paymentLink: data.paymentLink ?? false,
        requiresSignature: data.requiresSignature ?? kind === "contract",
        countersign: kind !== "invoice" && (data.requiresSignature ?? kind === "contract") && (data.countersign ?? false),
        paymentSchedule: kind === "invoice" ? (data.paymentSchedule ?? null) : null,
        fields: kind === "invoice" ? [] : (data.fields ?? []),
        reminders: data.reminders ?? true,
        createdBy: scope.userId,
      })
      .returning({ id: billingDocuments.id });
    return row!.id;
  } catch (error) {
    friendly(error);
  }
}

/** A deal the person can see (RLS), for a document made from it. */
async function dealFor(tx: UserTx, subAccountId: string, dealId: string) {
  if (!z.uuid().safeParse(dealId).success) throw new UserFacingError("Deal not found.");
  const [deal] = await tx
    .select({ id: opportunities.id, contactId: opportunities.contactId, title: opportunities.title, value: opportunities.value, currency: opportunities.currency })
    .from(opportunities)
    .where(and(eq(opportunities.subAccountId, subAccountId), eq(opportunities.id, dealId)));
  if (!deal) throw new UserFacingError("Deal not found.");
  return deal;
}

/** Changes a document. The number can be changed by hand (it must stay unique for its kind). */
export async function updateDocument(tx: UserTx, subAccountId: string, id: string, input: DocumentInput) {
  const data = documentInput.parse(input);
  const set: Partial<typeof billingDocuments.$inferInsert> = {};
  if (data.title !== undefined) set.title = data.title;
  if (data.subtitle !== undefined) set.subtitle = data.subtitle;
  if (data.style !== undefined) set.style = data.style;
  if (data.accentColor !== undefined) set.accentColor = data.accentColor;
  if (data.headerLocation !== undefined) set.headerLocation = data.headerLocation;
  if (data.number !== undefined) {
    if (!data.number) throw new UserFacingError("Enter a number.");
    set.number = data.number;
  }
  if (data.number || data.gstMode === "gst") {
    // A GST invoice's number (typed now, or kept when it becomes a GST invoice) must fit GST's format.
    const [old] = await tx.select({ kind: billingDocuments.kind, gstMode: billingDocuments.gstMode, number: billingDocuments.number }).from(billingDocuments).where(and(eq(billingDocuments.subAccountId, subAccountId), eq(billingDocuments.id, id)));
    const number = data.number || old?.number;
    if (old?.kind === "invoice" && (data.gstMode ?? old.gstMode) === "gst" && number && !GST_INVOICE_NUMBER.test(number)) throw new UserFacingError(GST_NUMBER_ERROR);
  }
  if (data.client) set.client = data.client;
  if (data.gstMode) set.gstMode = data.gstMode;
  if (data.currency) {
    const [old] = await tx.select({ currency: billingDocuments.currency }).from(billingDocuments).where(and(eq(billingDocuments.subAccountId, subAccountId), eq(billingDocuments.id, id)));
    if (old && old.currency !== data.currency) {
      const [paid] = await tx.select({ id: billingDocumentPayments.id }).from(billingDocumentPayments).where(and(eq(billingDocumentPayments.subAccountId, subAccountId), eq(billingDocumentPayments.documentId, id))).limit(1);
      if (paid) throw new UserFacingError("Part of it is already paid, so its currency can't be changed.");
      set.currency = data.currency;
    }
  }
  if (data.placeOfSupply !== undefined) set.placeOfSupply = data.placeOfSupply;
  else if (data.client) {
    // A place of supply nobody picked (the client's old state, or ours) follows the client's new state.
    const [old] = await tx.select({ client: billingDocuments.client, seller: billingDocuments.seller, placeOfSupply: billingDocuments.placeOfSupply }).from(billingDocuments).where(and(eq(billingDocuments.subAccountId, subAccountId), eq(billingDocuments.id, id)));
    if (old && old.placeOfSupply === (old.client.stateCode || (old.seller as DocumentSeller).stateCode || null)) set.placeOfSupply = null;
  }
  if (data.issueDate) set.issueDate = data.issueDate;
  if (data.dueDate !== undefined) set.dueDate = data.dueDate;
  if (data.lines) set.lines = data.lines as unknown as DocumentLine[];
  if (data.body !== undefined) set.body = data.body;
  if (data.notes !== undefined) set.notes = data.notes;
  if (data.terms !== undefined) set.terms = data.terms;
  if (data.showBankDetails !== undefined) set.showBankDetails = data.showBankDetails;
  if (data.paymentLink !== undefined) set.paymentLink = data.paymentLink;
  if (data.requiresSignature !== undefined) set.requiresSignature = data.requiresSignature;
  if (data.countersign !== undefined) set.countersign = data.countersign;
  if (data.requiresSignature === false) set.countersign = false;
  if (data.paymentSchedule !== undefined) set.paymentSchedule = data.paymentSchedule;
  if (data.fields !== undefined) set.fields = data.fields;
  if (data.reminders !== undefined) set.reminders = data.reminders;
  if (!Object.keys(set).length) return;
  try {
    const rows = await tx
      .update(billingDocuments)
      .set(set)
      .where(and(eq(billingDocuments.subAccountId, subAccountId), eq(billingDocuments.id, id)))
      .returning();
    if (!rows.length) throw new UserFacingError(NO_PERMISSION);
    // The client has it already: merge fields typed now are filled now.
    const filled = rows[0]!.status !== "draft" && (await filledDocument(tx, rows[0]!));
    if (filled) await tx.update(billingDocuments).set(filled).where(eq(billingDocuments.id, id));
    // Without a signature there's nobody else to sign either.
    if (data.requiresSignature === false) await tx.delete(billingDocumentSigners).where(eq(billingDocumentSigners.documentId, id));
  } catch (error) {
    if (error instanceof UserFacingError) throw error;
    friendly(error);
  }
}

/** Takes the client's details again from the contact and their company (e.g. after they filled in the billing details form). */
export async function refreshDocumentClient(tx: UserTx, subAccountId: string, id: string) {
  const [doc] = await tx.select({ contactId: billingDocuments.contactId }).from(billingDocuments).where(and(eq(billingDocuments.subAccountId, subAccountId), eq(billingDocuments.id, id)));
  if (!doc?.contactId) throw new UserFacingError("This document isn't linked to a contact.");
  const b = await contactBilling(tx, subAccountId, doc.contactId);
  try {
    await tx
      .update(billingDocuments)
      .set({ client: documentClientFrom(b), companyId: b?.companyId ?? null, placeOfSupply: b?.stateCode ?? null })
      .where(and(eq(billingDocuments.subAccountId, subAccountId), eq(billingDocuments.id, id)));
  } catch (error) {
    friendly(error);
  }
}

async function loadForAction(tx: UserTx, subAccountId: string, id: string) {
  const [doc] = await tx.select().from(billingDocuments).where(and(eq(billingDocuments.subAccountId, subAccountId), eq(billingDocuments.id, id)));
  if (!doc) throw new UserFacingError("Document not found.");
  return doc;
}

/** Checks a document is ready to go to the client. */
function readyToSend(doc: DocumentRow) {
  if (doc.status === "void") throw new UserFacingError("This document was voided.");
  if ((doc.kind === "estimate" || doc.kind === "invoice") && !doc.lines.length) throw new UserFacingError("Add at least one line first.");
  if ((doc.kind === "proposal" || doc.kind === "contract") && !doc.lines.length && !doc.body?.trim()) throw new UserFacingError("Write the document or add a line first.");
  if (doc.gstMode === "gst" && doc.lines.length && !(doc.seller as DocumentSeller).gstin) {
    throw new UserFacingError("Add your GSTIN in Business profile to send GST documents, or make this a non-GST document.");
  }
}

/** What changes when a draft (or a declined document) goes to the client: its status, and its merge fields filled for good. */
async function sending(tx: UserTx, doc: DocumentRow) {
  const goes = doc.status === "draft" || doc.status === "declined";
  return {
    ...(goes ? await filledDocument(tx, doc) : null),
    status: sentStatus(doc),
    sentAt: new Date(),
    ...(doc.status === "declined" ? { respondedAt: null, declineReason: null } : {}),
  };
}

/** The status a document has once it's with the client. */
function sentStatus(doc: DocumentRow): DocumentStatus {
  // A declined document that was changed goes back to the client as sent.
  if (doc.status !== "draft" && doc.status !== "declined") return doc.status as DocumentStatus;
  return doc.kind === "invoice" && doc.paidAt ? "paid" : "sent";
}

/** Marks a draft as sent without messaging anyone (to share the link yourself). Returns the client's link. */
export async function publishDocument(tx: UserTx, subAccountId: string, id: string, origin: string) {
  const doc = await loadForAction(tx, subAccountId, id);
  readyToSend(doc);
  if (doc.status === "draft" || doc.status === "declined") {
    await tx
      .update(billingDocuments)
      .set(await sending(tx, doc))
      .where(eq(billingDocuments.id, doc.id))
      .catch(friendly);
  }
  return documentLink(await clientPublicOrigin(tx, subAccountId, origin), doc.id);
}

export const SEND_CHANNELS = ["email", "whatsapp", "whatsapp_qr"] as const;
export type SendChannel = (typeof SEND_CHANNELS)[number];

/** "Hi Ravi, here is estimate EST-12 from ASR Media for ₹59,000.00: <link>" */
export function documentMessage(doc: { kind: string; number: string; total: number; currency: string; lines: unknown[] }, v: { firstName?: string | null; business: string; link: string }) {
  const what = `${KIND_LABEL[doc.kind as DocumentKind].toLowerCase()} ${doc.number}`;
  const amount = doc.lines.length ? ` for ${formatMoney(doc.total, doc.currency)}` : "";
  const ask = doc.kind === "contract" ? "Please review and sign it here" : doc.kind === "invoice" ? "You can view and pay it here" : "You can view and accept it here";
  return `Hi ${v.firstName?.trim() || "there"}, here is ${what} from ${v.business}${amount}. ${ask}: ${v.link}`;
}

/**
 * Sends the document's link to its contact by email or WhatsApp (through their conversation, like any message) and
 * marks it sent. Returns the link, and the queued message for the caller to deliver after the transaction.
 */
export async function sendDocument(
  tx: UserTx,
  scope: Scope,
  id: string,
  input: { channel: SendChannel; origin: string; message?: string | null },
): Promise<{ link: string; queued: QueuedMessage }> {
  const channel = z.enum(SEND_CHANNELS).parse(input.channel);
  const doc = await loadForAction(tx, scope.subAccountId, id);
  if (!doc.contactId) throw new UserFacingError("Link this document to a contact to send it, or copy the link instead.");
  readyToSend(doc);
  const [c] = await tx.select({ firstName: contacts.firstName }).from(contacts).where(eq(contacts.id, doc.contactId));
  const [account] = await tx.select({ name: subAccounts.name }).from(subAccounts).where(eq(subAccounts.id, scope.subAccountId));
  const business = account?.name ?? "us";
  const link = documentLink(await clientPublicOrigin(tx, scope.subAccountId, input.origin), doc.id);
  const custom = input.message?.trim();
  if (custom && custom.length > 2000) throw new UserFacingError("Keep the message under 2,000 characters.");
  const body = custom ? (custom.includes("{{link}}") ? custom.replaceAll("{{link}}", link) : `${custom}\n\n${link}`) : documentMessage(doc, { firstName: c?.firstName, business, link });
  let queued: QueuedMessage | null;
  try {
    const conversationId = await openConversation(tx, scope, doc.contactId);
    queued = await queueMessage(tx, scope, conversationId, { channel, subject: channel === "email" ? `${KIND_LABEL[doc.kind as DocumentKind]} ${doc.number} from ${business}` : undefined, body });
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("Sending needs access to Conversations. Copy the link instead.");
    throw error;
  }
  if (!queued) throw new UserFacingError("The message couldn't be sent. Copy the link instead.");
  await tx
    .update(billingDocuments)
    .set(await sending(tx, doc))
    .where(eq(billingDocuments.id, doc.id))
    .catch(friendly);
  return { link, queued };
}

export const paymentInput = z.object({
  method: z.enum(PAYMENT_METHODS).default("bank"),
  reference: optional(200),
  /** Paise; the document's total when left out. */
  amount: z.coerce.number().int().min(1).max(2_000_000_000).nullish(),
  paidOn: date,
});

/**
 * Records a payment the client made by bank transfer, UPI, cash or cheque (or online, outside the app). An invoice
 * takes payments in parts (the amount defaults to what's left) and turns paid once they cover its total; an estimate
 * or contract is paid in one go, keeps its status and shows it's paid (its invoice is then marked paid too).
 */
export async function recordDocumentPayment(tx: UserTx, subAccountId: string, id: string, input: z.input<typeof paymentInput>) {
  const p = paymentInput.parse(input);
  const doc = await loadForAction(tx, subAccountId, id);
  if (doc.status === "void") throw new UserFacingError("This document was voided.");
  if (doc.kind === "proposal") throw new UserFacingError("Convert the proposal to an estimate or invoice to record a payment.");
  const paidAt = p.paidOn ? new Date(`${p.paidOn}T12:00:00+05:30`) : new Date();
  if (paidAt.getTime() > Date.now() + 86_400_000) throw new UserFacingError("The payment date can't be in the future.");
  if (doc.kind === "invoice") {
    // Invoices take payments in parts: each is a row, and the invoice turns paid once they cover the total.
    if (doc.paidAt) throw new UserFacingError("This invoice is already paid.");
    if (p.method === "razorpay") throw new UserFacingError("Razorpay payments are added by themselves when the client pays online. Pick how else they paid.");
    const [paid] = await tx.select({ n: sql<number>`coalesce(sum(${billingDocumentPayments.amount}), 0)::int` }).from(billingDocumentPayments).where(eq(billingDocumentPayments.documentId, doc.id));
    const left = doc.total - (paid?.n ?? 0);
    if (left <= 0) throw new UserFacingError("Nothing is left to pay on this invoice.");
    await tx
      .insert(billingDocumentPayments)
      .values({ agencyId: doc.agencyId, subAccountId: doc.subAccountId, documentId: doc.id, amount: p.amount ?? left, method: p.method, reference: p.reference, paidAt })
      .catch(friendly);
    return;
  }
  await tx
    .update(billingDocuments)
    .set({
      paidAt,
      paidAmount: p.amount ?? doc.total,
      paymentMethod: p.method,
      paymentReference: p.reference,
      status: doc.kind === "invoice" && doc.status !== "draft" ? "paid" : doc.status,
    })
    .where(eq(billingDocuments.id, doc.id))
    .catch(friendly);
}

/**
 * Removes a payment the team recorded on an invoice (a mistake). If the invoice was paid, it's unpaid again. Online
 * payments stay (refund them from Payments instead).
 */
export async function removeDocumentPayment(tx: UserTx, subAccountId: string, documentId: string, paymentId: string) {
  const rows = await tx
    .delete(billingDocumentPayments)
    .where(
      and(
        eq(billingDocumentPayments.subAccountId, subAccountId),
        eq(billingDocumentPayments.documentId, documentId),
        eq(billingDocumentPayments.id, paymentId),
        isNull(billingDocumentPayments.orderId),
      ),
    )
    .returning({ id: billingDocumentPayments.id })
    .catch(friendly);
  if (!rows.length) throw new UserFacingError("That payment can't be removed. Online payments are refunded from Payments.");
}

/** Undoes a recorded payment (a mistake): an invoice goes back to sent. */
export async function clearDocumentPayment(tx: UserTx, subAccountId: string, id: string) {
  const doc = await loadForAction(tx, subAccountId, id);
  if (!doc.paidAt) return;
  const [row] = await tx.select({ id: billingDocumentPayments.id }).from(billingDocumentPayments).where(eq(billingDocumentPayments.documentId, doc.id)).limit(1);
  if (row) throw new UserFacingError("Remove the payments one by one in the Payment card.");
  if (doc.paymentMethod === "razorpay") throw new UserFacingError("This was paid online through Razorpay; refund it from Payments instead.");
  await tx
    .update(billingDocuments)
    .set({ paidAt: null, paidAmount: null, paymentMethod: null, paymentReference: null, status: doc.status === "paid" ? (doc.viewedAt ? "viewed" : "sent") : doc.status })
    .where(eq(billingDocuments.id, doc.id))
    .catch(friendly);
}

/** Cancels a sent document: it keeps its number (shown as void to the client). Drafts are deleted instead. */
export async function voidDocument(tx: UserTx, subAccountId: string, id: string) {
  const doc = await loadForAction(tx, subAccountId, id);
  if (doc.status === "draft") throw new UserFacingError("Delete a draft instead.");
  if (doc.paymentMethod === "razorpay" && doc.paidAt) throw new UserFacingError("This was paid online; refund it from Payments first.");
  const [online] = await tx
    .select({ id: billingDocumentPayments.id })
    .from(billingDocumentPayments)
    .where(and(eq(billingDocumentPayments.documentId, doc.id), sql`${billingDocumentPayments.orderId} is not null`))
    .limit(1);
  if (online) throw new UserFacingError("Part of this was paid online; refund it from Payments first.");
  await tx.update(billingDocuments).set({ status: "void" }).where(eq(billingDocuments.id, doc.id)).catch(friendly);
}

/** Deletes a draft (the newest draft's number goes back to its series). */
export async function deleteDocument(tx: UserTx, subAccountId: string, id: string) {
  const rows = await tx
    .delete(billingDocuments)
    .where(and(eq(billingDocuments.subAccountId, subAccountId), eq(billingDocuments.id, id), eq(billingDocuments.status, "draft")))
    .returning({ id: billingDocuments.id })
    .catch(friendly);
  if (!rows.length) throw new UserFacingError("Only drafts can be deleted; void a sent document instead.");
}

/**
 * Makes the next document from this one (proposal → estimate → contract → invoice): same client, lines, GST setting
 * and notes. A contract starts with the account's agreement text. An invoice made from a paid estimate or contract
 * comes out paid (with the same payment). Returns the new draft's id.
 */
export async function convertDocument(tx: UserTx, scope: Scope, id: string, to: DocumentKind, opts: { gstMode?: "gst" | "non_gst" } = {}) {
  const doc = await loadForAction(tx, scope.subAccountId, id);
  if (!CONVERTS_TO[doc.kind as DocumentKind].includes(to)) throw new UserFacingError(`A ${doc.kind} can't be turned into a ${to}.`);
  if (doc.status === "void") throw new UserFacingError("This document was voided.");
  const settings = await getBillingSettings(tx, scope.subAccountId);
  // A proposal becoming an estimate keeps the client's choices open; anything else takes the lines as they stand.
  const base = doc.lines.map(({ productId, name, description, hsnSac, qty, unitPrice, rate, optional, selected, qtyEditable, maxQty }) => ({ productId, name, description, hsnSac, qty, unitPrice, rate, optional, selected, qtyEditable, maxQty }));
  const lines = CHOICE_KINDS.includes(to) ? base.map((l) => lineInput.parse(l)) : applyChoices(base, null);
  try {
    const [row] = await tx
      .insert(billingDocuments)
      .values({
        agencyId: scope.agencyId,
        subAccountId: scope.subAccountId,
        kind: to,
        number: "",
        title: doc.title,
        // Its style, colour and city come along too (the billing_document_look trigger).
        subtitle: to === "invoice" ? null : doc.subtitle,
        contactId: doc.contactId,
        companyId: doc.companyId,
        dealId: doc.dealId,
        client: doc.client,
        gstMode: opts.gstMode ?? doc.gstMode,
        placeOfSupply: doc.placeOfSupply,
        currency: doc.currency,
        lines: lines as unknown as DocumentLine[],
        body: to === "contract" ? (doc.kind === "proposal" ? doc.body : null) ?? settings.defaultContract : to === "invoice" ? null : doc.body,
        notes: doc.notes,
        terms: doc.terms ?? settings.defaultTerms,
        showBankDetails: doc.showBankDetails,
        paymentLink: doc.paymentLink,
        requiresSignature: to === "contract" || (to !== "invoice" && doc.requiresSignature),
        countersign: to !== "invoice" && doc.countersign && (to === "contract" || doc.requiresSignature),
        fields: to === "invoice" ? [] : doc.fields,
        sourceDocumentId: doc.id,
        ...(to === "invoice" && doc.paidAt
          ? { paidAt: doc.paidAt, paidAmount: doc.paidAmount, paymentMethod: doc.paymentMethod, paymentReference: doc.paymentReference }
          : {}),
        createdBy: scope.userId,
      })
      .returning({ id: billingDocuments.id });
    return row!.id;
  } catch (error) {
    friendly(error);
  }
}

/** Contacts to pick from for a new document (the most recently added first). */
export async function documentContactChoices(tx: UserTx, subAccountId: string) {
  const rows = await tx
    .select({ id: contacts.id, firstName: contacts.firstName, lastName: contacts.lastName, email: contacts.email, phone: contacts.phone, companyName: contacts.companyName })
    .from(contacts)
    .where(eq(contacts.subAccountId, subAccountId))
    .orderBy(descNullsLast(contacts.createdAt))
    .limit(1000);
  return rows.map((r) => ({ id: r.id, name: contactDisplayName(r), detail: [r.companyName, r.email ?? r.phone].filter(Boolean).join(" · ") }));
}

/** Products to add as lines: the price before GST and the GST rate each starts with (changeable per line). */
export async function documentProductChoices(tx: UserTx, subAccountId: string) {
  const [tp] = await tx.select({ rate: taxProfiles.gstRate, hsn: taxProfiles.hsnSac }).from(taxProfiles).where(eq(taxProfiles.subAccountId, subAccountId));
  const rows = await tx
    .select({ id: products.id, name: products.name, description: products.description, amount: products.amount, currency: products.currency, gstApplicable: products.gstApplicable, gstInclusive: products.gstInclusive, hsnSac: products.hsnSac, billing: products.billing, status: products.status })
    .from(products)
    .where(and(eq(products.subAccountId, subAccountId), eq(products.status, "active")))
    .orderBy(products.name)
    .limit(500);
  return rows.map((p) => {
    const rate = p.gstApplicable ? (tp?.rate ?? 18) : 0;
    return {
      id: p.id,
      name: p.name,
      description: p.description,
      currency: p.currency,
      billing: p.billing,
      hsnSac: p.hsnSac ?? tp?.hsn ?? null,
      rate,
      unitPrice: p.gstApplicable && p.gstInclusive && rate ? Math.round((p.amount * 100) / (100 + rate)) : p.amount,
    };
  });
}
export type DocumentProductChoice = Awaited<ReturnType<typeof documentProductChoices>>[number];

/** A contact's documents (their page). */
export const contactDocuments = (tx: UserTx, subAccountId: string, contactId: string) => listDocuments(tx, subAccountId, { contactId, limit: 20 });

// ── The client's link ─────────────────────────────────────────────────────────────────

function linkKey() {
  const raw = process.env.APP_ENCRYPTION_KEY;
  if (!raw) throw new Error("APP_ENCRYPTION_KEY is not set");
  return createHmac("sha256", Buffer.from(raw, "base64")).update("billing-document-link").digest();
}

/** `<document id>.<signature>`: the client's link to a document (/doc/<token>). */
export const documentToken = (id: string) => `${id}.${createHmac("sha256", linkKey()).update(id).digest("base64url").slice(0, 22)}`;

export function verifyDocumentToken(token: string): string | null {
  const [id, sig, ...rest] = token.split(".");
  if (!id || !sig || rest.length || !/^[0-9a-f-]{36}$/i.test(id)) return null;
  const expected = documentToken(id).split(".")[1]!;
  return sig.length === expected.length && timingSafeEqual(Buffer.from(sig), Buffer.from(expected)) ? id : null;
}

export const documentLink = (origin: string, id: string) => `${origin.replace(/\/+$/, "")}/doc/${documentToken(id)}`;

/** A document in the client's portal (docs/DOCUMENTS.md "In the client portal"); `path` opens it on its signed link. */
export type StudentDocument = {
  id: string;
  kind: DocumentKind;
  number: string;
  title: string | null;
  status: DocumentStatus;
  currency: string;
  total: number;
  /** Invoices: paise still to pay (0 once paid; always 0 for other kinds). */
  left: number;
  issueDate: string;
  /** Invoices: the next unpaid part's date (or the due date); others: valid until. */
  dueDate: string | null;
  path: string;
};

/** The documents the account sent a signed-in portal contact (withService, after checking the student session). */
export async function studentDocuments(service: UserTx, subAccountId: string, contactId: string): Promise<StudentDocument[]> {
  const [r] = await service.execute<{ d: Omit<StudentDocument, "path">[] }>(sql`select app.student_documents(${subAccountId}, ${contactId}) as d`);
  return (r?.d ?? []).map((d) => ({ ...d, path: `/doc/${documentToken(d.id)}` }));
}

export type PublicDocument = {
  id: string;
  kind: DocumentKind;
  number: string;
  title: string | null;
  status: DocumentStatus;
  client: DocumentClient;
  seller: DocumentSeller;
  gstMode: "gst" | "non_gst";
  placeOfSupply: string | null;
  currency: string;
  lines: DocumentLine[];
  subtotal: number;
  cgst: number;
  sgst: number;
  igst: number;
  total: number;
  issueDate: string;
  dueDate: string | null;
  body: string | null;
  notes: string | null;
  terms: string | null;
  requiresSignature: boolean;
  paymentLink: boolean;
  /** The Pay button shows: the payment link is on and the document can be paid now. */
  payOnline: boolean;
  /** A recurring estimate or contract: what it bills every period (null when it has no subscription products). */
  recurring: DocumentRecurring | null;
  paymentMethod: string | null;
  signerName: string | null;
  signature: string | null;
  respondedAt: string | null;
  declineReason: string | null;
  paidAt: string | null;
  /** Paise paid so far (all of it once paid). */
  amountPaid: number;
  /** What the client pays now (the next part of the schedule, or what's left); 0 once paid. */
  dueNow: number;
  /** An invoice's payment schedule with each part's amount and what's left of it. */
  schedule: SchedulePart[] | null;
  /** Who else signs and who has so far (null when only the client signs). */
  signing: DocumentSigning | null;
  /** Fields the client fills in, and their answers once they have. */
  fields: DocumentField[];
  fieldValues: DocumentFieldValues;
  /** The document's own colour, else Document settings', else the first Brand Kit colour (null: none): documentPalette. */
  accentColor?: string | null;
  /** The document's own style, else Document settings', else the kind's (docs/DOCUMENTS.md "Styles"). */
  style?: DocumentStyle;
  /** Under the title, e.g. "for Asha Rao". */
  subtitle?: string | null;
  /** The city under the company name (editorial). */
  headerLocation?: string | null;
  business: string;
  bank: { accountName: string | null; accountNumber: string | null; ifsc: string | null; bankName: string | null; branch: string | null; upiId: string | null; note: string | null } | null;
};

export type DocumentSigning = {
  clientSigned: boolean;
  signers: { name: string; signedAt: string | null; signerName: string | null; signature: string | null }[];
  countersign: boolean;
  countersignedAt: string | null;
  countersignerName: string | null;
  countersignature: string | null;
};

/** The client's copy (withService, after the link's signature is checked). Null for a bad link or a draft. */
export async function getPublicDocument(service: UserTx, token: string): Promise<PublicDocument | null> {
  const id = verifyDocumentToken(token);
  if (!id) return null;
  const [r] = await service.execute<{ doc: PublicDocument | null }>(sql`select app.document_public(${id}) as doc`);
  return r?.doc ?? null;
}

/** The client accepts (signing when asked) or declines (withService, after the link's signature is checked). */
export async function respondToDocument(
  service: UserTx,
  token: string,
  input: { accept: boolean; name?: string | null; signature?: string | null; reason?: string | null; ip?: string | null; choices?: LineChoice[] | null; values?: DocumentFieldValues | null },
): Promise<DocumentStatus | "waiting"> {
  const id = verifyDocumentToken(token);
  if (!id) throw new UserFacingError("This link isn't valid.");
  try {
    // The client's answers to the document's fields go in first (required ones checked), in the same transaction.
    if (input.accept) await service.execute(sql`select app.document_fill(${id}, ${JSON.stringify(input.values ?? {})}::jsonb)`);
    const [r] = await service.execute<{ status: DocumentStatus | "waiting" }>(
      sql`select app.document_respond(${id}, ${input.accept}, ${input.name ?? null}, ${input.signature ?? null}, ${input.ip ?? null}, ${input.reason ?? null}, ${input.choices ? JSON.stringify(input.choices) : null}::jsonb) as status`,
    );
    return r!.status;
  } catch (error) {
    answerError(error);
  }
}

function answerError(error: unknown): never {
  const cause = (error as { cause?: { code?: string; message?: string } }).cause;
  if (cause?.code === "55000" || cause?.code === "22023") throw new UserFacingError(`${cause.message!.charAt(0).toUpperCase()}${cause.message!.slice(1)}.`);
  throw error;
}

// ── More signers and countersigning (docs/DOCUMENTS.md "More signers and countersigning") ─────────────

const MAX_SIGNERS = 5;

/** `s.<signer id>.<signature>`: another signer's own link to the document (/doc/<token>). */
export const signerToken = (id: string) => `s.${id}.${createHmac("sha256", linkKey()).update(`signer:${id}`).digest("base64url").slice(0, 22)}`;

export function verifySignerToken(token: string): string | null {
  const [s, id, sig, ...rest] = token.split(".");
  if (s !== "s" || !id || !sig || rest.length || !/^[0-9a-f-]{36}$/i.test(id)) return null;
  const expected = signerToken(id).split(".")[2]!;
  return sig.length === expected.length && timingSafeEqual(Buffer.from(sig), Buffer.from(expected)) ? id : null;
}

export const signerLink = (origin: string, id: string) => `${origin.replace(/\/+$/, "")}/doc/${signerToken(id)}`;

/** A document's other signers, in signing order, with their contact's details. */
export async function listDocumentSigners(tx: UserTx, documentId: string) {
  return tx
    .select({
      id: billingDocumentSigners.id,
      contactId: billingDocumentSigners.contactId,
      name: billingDocumentSigners.name,
      email: contacts.email,
      phone: contacts.phone,
      signedAt: billingDocumentSigners.signedAt,
      signerName: billingDocumentSigners.signerName,
      signature: billingDocumentSigners.signature,
    })
    .from(billingDocumentSigners)
    .leftJoin(contacts, eq(contacts.id, billingDocumentSigners.contactId))
    .where(eq(billingDocumentSigners.documentId, documentId))
    .orderBy(asc(billingDocumentSigners.position), asc(billingDocumentSigners.createdAt));
}
export type DocumentSignerRow = Awaited<ReturnType<typeof listDocumentSigners>>[number];

const SIGNED_LOCK = "Someone has signed it, so signers can't be changed now.";

/** Adds a contact who signs the document too (up to 5). The document must ask for a signature. */
export async function addDocumentSigner(tx: UserTx, scope: Omit<Scope, "userId">, documentId: string, contactId: string) {
  const doc = await loadForAction(tx, scope.subAccountId, documentId);
  if (doc.kind === "invoice" || !doc.requiresSignature) throw new UserFacingError("Turn on signing for this document first.");
  if (!["draft", "sent", "viewed", "declined"].includes(doc.status)) throw new UserFacingError("This document can't take more signers now.");
  if (doc.contactId === contactId) throw new UserFacingError("That's the document's client: they sign on the main link.");
  const [c] = await tx.select({ id: contacts.id, firstName: contacts.firstName, lastName: contacts.lastName, email: contacts.email, phone: contacts.phone }).from(contacts).where(and(eq(contacts.subAccountId, scope.subAccountId), eq(contacts.id, contactId)));
  if (!c) throw new UserFacingError("Contact not found.");
  const name = contactDisplayName(c).slice(0, 120) || "Signer";
  const [{ n } = { n: 0 }] = await tx.select({ n: sql<number>`count(*)::int` }).from(billingDocumentSigners).where(eq(billingDocumentSigners.documentId, documentId));
  if (n >= MAX_SIGNERS) throw new UserFacingError(`Up to ${MAX_SIGNERS} other signers.`);
  try {
    const [row] = await tx
      .insert(billingDocumentSigners)
      .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, documentId, contactId, name, position: n })
      .returning({ id: billingDocumentSigners.id });
    return row!.id;
  } catch (error) {
    const code = (error as { cause?: { code?: string } }).cause?.code;
    if (isUniqueViolation(error)) throw new UserFacingError("That contact already signs this document.");
    if (code === "54000") throw new UserFacingError(`Up to ${MAX_SIGNERS} other signers.`);
    if (isPermissionDenied(error)) throw new UserFacingError(doc.status === "sent" || doc.status === "viewed" ? SIGNED_LOCK : NO_PERMISSION);
    throw error;
  }
}

/** Takes a signer off the document (before anyone has signed). */
export async function removeDocumentSigner(tx: UserTx, subAccountId: string, documentId: string, signerId: string) {
  const rows = await tx
    .delete(billingDocumentSigners)
    .where(and(eq(billingDocumentSigners.subAccountId, subAccountId), eq(billingDocumentSigners.documentId, documentId), eq(billingDocumentSigners.id, signerId)))
    .returning({ id: billingDocumentSigners.id });
  if (!rows.length) throw new UserFacingError(SIGNED_LOCK);
}

/** Someone in the account countersigns in the app: a drawn signature, or "saved" for the one in Document settings. Returns the document's status, or "waiting" for the others. */
export async function countersignDocument(tx: UserTx, subAccountId: string, id: string, input: { name: string; signature: string }): Promise<DocumentStatus | "waiting"> {
  try {
    const [r] = await tx.execute<{ status: DocumentStatus | "waiting" }>(sql`select app.document_countersign(${subAccountId}, ${id}, ${input.name}, ${input.signature}) as status`);
    return r!.status;
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError(NO_PERMISSION);
    answerError(error);
  }
}

export type SignerDocument = {
  doc: PublicDocument;
  signer: { name: string; signedAt: string | null; signerName: string | null; canSign: boolean; waitingForClient: boolean };
};

/** Another signer's page (withService, after their link's signature is checked). Null for a bad link. */
export async function getSignerDocument(service: UserTx, token: string): Promise<SignerDocument | null> {
  const id = verifySignerToken(token);
  if (!id) return null;
  const [r] = await service.execute<{ page: SignerDocument | null }>(sql`select app.document_signer_public(${id}) as page`);
  return r?.page ?? null;
}

/** Another signer signs or declines (withService, after their link's signature is checked). */
export async function respondAsSigner(
  service: UserTx,
  token: string,
  input: { accept: boolean; name?: string | null; signature?: string | null; reason?: string | null; ip?: string | null },
): Promise<DocumentStatus | "waiting"> {
  const id = verifySignerToken(token);
  if (!id) throw new UserFacingError("This link isn't valid.");
  try {
    const [r] = await service.execute<{ status: DocumentStatus | "waiting" }>(
      sql`select app.document_signer_respond(${id}, ${input.accept}, ${input.name ?? null}, ${input.signature ?? null}, ${input.ip ?? null}, ${input.reason ?? null}) as status`,
    );
    return r!.status;
  } catch (error) {
    answerError(error);
  }
}

/** "Hi Priya, please review and sign contract CON-3 from ASR Media here: <link>" */
export function signerMessage(doc: { kind: string; number: string }, v: { firstName?: string | null; business: string; link: string }) {
  return `Hi ${v.firstName?.trim() || "there"}, please review and sign ${KIND_LABEL[doc.kind as DocumentKind].toLowerCase()} ${doc.number} from ${v.business} here: ${v.link}`;
}

/** Sends a signer their own link by email or WhatsApp (the document must already be out with the client). */
export async function sendToSigner(
  tx: UserTx,
  scope: Scope,
  documentId: string,
  signerId: string,
  input: { channel: SendChannel; origin: string },
): Promise<{ link: string; queued: QueuedMessage }> {
  const channel = z.enum(SEND_CHANNELS).parse(input.channel);
  const doc = await loadForAction(tx, scope.subAccountId, documentId);
  if (doc.status !== "sent" && doc.status !== "viewed") throw new UserFacingError("Send the document to the client first.");
  const [s] = await tx.select().from(billingDocumentSigners).where(and(eq(billingDocumentSigners.documentId, doc.id), eq(billingDocumentSigners.id, signerId)));
  if (!s) throw new UserFacingError("Signer not found.");
  if (s.signedAt) throw new UserFacingError("They've already signed.");
  if (!s.contactId) throw new UserFacingError("This signer's contact was deleted. Copy their link instead.");
  const [c] = await tx.select({ firstName: contacts.firstName }).from(contacts).where(eq(contacts.id, s.contactId));
  const [account] = await tx.select({ name: subAccounts.name }).from(subAccounts).where(eq(subAccounts.id, scope.subAccountId));
  const business = account?.name ?? "us";
  const link = signerLink(await clientPublicOrigin(tx, scope.subAccountId, input.origin), s.id);
  let queued: QueuedMessage | null;
  try {
    const conversationId = await openConversation(tx, scope, s.contactId);
    queued = await queueMessage(tx, scope, conversationId, {
      channel,
      subject: channel === "email" ? `Please sign ${KIND_LABEL[doc.kind as DocumentKind].toLowerCase()} ${doc.number} from ${business}` : undefined,
      body: signerMessage(doc, { firstName: c?.firstName, business, link }),
    });
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("Sending needs access to Conversations. Copy the link instead.");
    throw error;
  }
  if (!queued) throw new UserFacingError("The message couldn't be sent. Copy the link instead.");
  return { link, queued };
}

// ── Paying online ─────────────────────────────────────────────────────────────────────

type CheckoutRow = {
  document_id: string;
  sub_account_id: string;
  label: string;
  amount: number;
  currency: string;
  customer: { name: string; email: string; phone: string };
  provider: ProviderKey;
  public_key: string | null;
  encrypted_secret: string;
  pending_order_id: string | null;
  pending_url: string | null;
  recurring: DocumentRecurring | null;
};

/**
 * The client's Pay button (withService, after the link's signature is checked): a payment link with the account's own
 * Razorpay (or Stripe) for the document's total, reused while it's pending. When the provider confirms the payment,
 * the database marks the document paid (and makes the paid invoice for an estimate or contract). Returns where to go.
 */
export async function startDocumentPayment(service: UserTx, token: string, origin: string, f: typeof fetch = fetch): Promise<string> {
  return (await startDocumentCheckout(service, token, origin, {}, f)).url;
}

/** The same for our own page, which can open the gateway's window (`popup`; docs/PAYMENTS.md "Checkout pop-ups"). */
export async function startDocumentCheckout(
  service: UserTx,
  token: string,
  origin: string,
  opts: { popup?: boolean } = {},
  f: typeof fetch = fetch,
): Promise<{ url: string; orderId?: string; popup?: CheckoutPopup | null }> {
  const id = verifyDocumentToken(token);
  if (!id) throw new UserFacingError("This link isn't valid.");
  const [r] = await service.execute<CheckoutRow>(sql`select * from app.document_checkout(${id})`);
  if (!r) throw new UserFacingError("This can't be paid online right now. Use the bank details, or ask us for a new link.");
  const base = origin.replace(/\/+$/, "");
  if (r.recurring) return { url: r.pending_url ?? (await startDocumentSubscription(service, r, token, base, f)) };
  const request = async (orderId: string): Promise<PopupRequest> => ({
    orderId,
    amount: r.amount,
    currency: r.currency,
    productName: r.label,
    description: null,
    customer: r.customer,
    returnUrl: `${base}/pay/return?order=${orderId}`,
    cancelUrl: `${base}/doc/${token}`,
    notifyUrl: paymentWebhookUrl(base, r.provider, r.sub_account_id),
    startUrl: payuStartUrl(base, orderId),
    ...popupUrls(base, orderId),
    brand: await checkoutBrand(service, r.sub_account_id),
  });
  const creds = await gatewayCredentials(service, r.sub_account_id, r);
  if (r.pending_url) {
    // PayPal's own page lapses after a few hours: asked for again when it's opened (orderFallback).
    const pendingUrl = r.provider === "paypal" && r.pending_order_id ? fallbackUrl(base, r.pending_order_id) : r.pending_url;
    if (!opts.popup || !r.pending_order_id) return { url: pendingUrl };
    const [o] = await service.execute<{ provider_ref: string }>(sql`select provider_ref from app.get_order(${r.pending_order_id}::uuid)`);
    const again = await request(r.pending_order_id);
    const reopen = async () => (o ? resumePopup(creds, await retryRef(service, creds, r.pending_order_id!, o.provider_ref, f, again), again, f) : null);
    const popup = await reopen().catch(() => null);
    return { url: pendingUrl, orderId: r.pending_order_id, popup };
  }
  const orderId = randomUUID();
  let result;
  try {
    result = await startPayment(creds, await request(orderId), { popup: opts.popup === true, fallback: fallbackUrl(base, orderId) }, f);
  } catch (error) {
    if (error instanceof ProviderError) throw new UserFacingError(`Payment couldn't start: ${error.message}`);
    console.error("payment provider unreachable", error);
    throw new UserFacingError("Payment couldn't start. Please try again in a minute.");
  }
  await service.execute(sql`select app.create_document_order(${orderId}, ${id}, ${r.provider}, ${result.providerRef}, ${result.url})`);
  return { url: result.url, orderId, popup: result.popup };
}

/**
 * A recurring estimate or contract (docs/DOCUMENTS.md "Recurring estimates"): a subscription with the account's own
 * Razorpay, Stripe or PayPal, using the same plan, checkout and charge recording as product subscriptions. The first payment
 * also carries the one-time items. Each charge then makes a paid invoice (app.document_charge_invoice).
 */
async function startDocumentSubscription(service: UserTx, r: CheckoutRow, token: string, base: string, f: typeof fetch): Promise<string> {
  const rec = r.recurring!;
  if (rec.error !== undefined) throw new UserFacingError("This can't be paid online right now. Use the bank details, or ask us for a new link.");
  // document_checkout picks Razorpay, Stripe or PayPal for these; PayU, Cashfree and Instamojo take one-time payments only.
  if (!isRecurringProvider(r.provider)) throw new UserFacingError("This can't be paid online right now. Use the bank details, or ask us for a new link.");
  const subscriptionId = randomUUID();
  const creds = await gatewayCredentials(service, r.sub_account_id, r);
  const interval = rec.interval as BillingInterval;
  let result;
  try {
    const planId =
      r.provider === "paypal"
        ? await createPayPalPlan(creds, { amount: rec.amount, currency: r.currency, interval, intervalCount: rec.intervalCount, totalCount: rec.totalCount, productName: r.label, firstExtra: rec.oneTime }, f)
        : r.provider === "razorpay" ? await createRazorpayPlan(creds, { amount: rec.amount, currency: r.currency, interval, intervalCount: rec.intervalCount, productName: r.label, description: null }, f) : null;
    result = await createRecurringCheckout(
      creds,
      {
        subscriptionId,
        amount: rec.amount,
        currency: r.currency,
        productName: r.label,
        description: null,
        interval,
        intervalCount: rec.intervalCount,
        totalCount: rec.totalCount,
        customer: r.customer,
        planId,
        returnUrl: `${base}/pay/return?subscription=${subscriptionId}`,
        cancelUrl: `${base}/doc/${token}`,
        addons: rec.oneTime > 0 ? [{ name: "One-time items", amount: rec.oneTime }] : [],
      },
      f,
    );
  } catch (error) {
    if (error instanceof ProviderError) throw new UserFacingError(`Payment couldn't start: ${error.message}`);
    console.error("payment provider unreachable", error);
    throw new UserFacingError("Payment couldn't start. Please try again in a minute.");
  }
  await service.execute(
    sql`select app.create_document_subscription(${subscriptionId}, ${r.document_id}, ${r.provider}, ${result.providerRef}, ${result.providerSubscriptionId}, ${result.url})`,
  );
  return result.url;
}

type DueEmail = { id: string; sub_account_id: string; contact_id: string; email: string; first_name: string | null; kind: string; number: string; total: number; currency: string; business: string };

/** The email a client gets with a paid invoice made from an online payment (or a subscription charge). */
export function paidDocumentEmail(d: Pick<DueEmail, "kind" | "number" | "total" | "currency" | "business" | "first_name">, link: string) {
  const what = `${KIND_LABEL[d.kind as DocumentKind] ?? "Invoice"} ${d.number}`;
  return {
    subject: `${what} from ${d.business} (paid)`.slice(0, 200),
    body: `Hi ${d.first_name?.trim() || "there"},\n\nThank you for your payment of ${formatMoney(d.total, d.currency)}. Here is your ${what.charAt(0).toLowerCase()}${what.slice(1)}, marked paid:\n${link}\n\nYou can download it as a PDF from that page.\n\n${d.business}`,
    presentation: {
      intro: `Hi ${d.first_name?.trim() || "there"},\n\nThank you for your payment.`,
      details: [
        { label: "Invoice no.", value: d.number },
        { label: "Amount paid", value: formatMoney(d.total, d.currency), emphasize: true },
      ],
      button: { label: "View invoice", url: link },
      signoff: "Thanks,",
    } satisfies EmailPresentation,
  };
}

/**
 * The tick: emails clients the paid invoices made by online payments, from the account's own email (like form
 * confirmations). Each is sent once; a failed send isn't retried (the invoice is on the document's page).
 */
export async function runDocumentEmails(run: <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>, opts: { limit?: number; deps?: DocumentMailDeps; origin?: string | null } = {}) {
  const appAddress = opts.origin ?? appOrigin();
  if (!appAddress) return { due: 0, sent: 0 };
  // Each account's links open on its own working domain, else the app's address.
  const originsFor = clientOriginsForRun(run, appAddress);
  const due = await run((tx) => tx.execute<DueEmail>(sql`select * from app.documents_email_due(${opts.limit ?? 25}::int)`));
  let sent = 0;
  for (const d of due) {
    try {
      const origin = (await originsFor(d.sub_account_id)).links ?? appAddress;
      const email = paidDocumentEmail(d, documentLink(origin, d.id));
      const status = await run(async (tx) => {
        await tx.execute(sql`select app.document_mark_emailed(${d.id})`);
        const [row] = await tx.execute<{ id: string | null }>(sql`select app.queue_system_email(${d.sub_account_id}::uuid, ${d.contact_id}::uuid, ${email.subject}, ${email.body}) as id`);
        if (!row?.id) return "failed" as const;
        return deliverDocumentMessage(tx, d.id, { messageId: row.id, subAccountId: d.sub_account_id, channel: "email", to: d.email, subject: email.subject, body: email.body, presentation: email.presentation }, opts.deps);
      });
      if (status === "sent") sent++;
    } catch (error) {
      console.error("document email failed", d.id, error);
    }
  }
  return { due: due.length, sent };
}

type DueReminder = {
  id: string;
  sub_account_id: string;
  contact_id: string;
  email: string;
  first_name: string | null;
  number: string;
  due_date: string;
  offset_days: number;
  /** Today minus the due date: -3 is due in three days, 2 is two days late. */
  days: number;
  amount: number;
  currency: string;
  business: string;
  part: string | null;
};

const longDate = (iso: string) => new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

/** A payment reminder for an unpaid invoice (or its next schedule part), before, on or after its due date. */
export function invoiceReminderEmail(d: Pick<DueReminder, "first_name" | "number" | "due_date" | "days" | "amount" | "currency" | "business" | "part">, link: string) {
  const amount = formatMoney(d.amount, d.currency);
  const what = d.part ? `${amount} (${d.part}) on invoice ${d.number}` : `${amount} on invoice ${d.number}`;
  const when = longDate(d.due_date);
  const n = Math.abs(d.days);
  const days = `${n} day${n === 1 ? "" : "s"}`;
  const [subject, line] =
    d.days < 0
      ? [`Reminder: invoice ${d.number} is due on ${when}`, `A friendly reminder that ${what} is due in ${days}, on ${when}.`]
      : d.days === 0
        ? [`Invoice ${d.number} is due today`, `A friendly reminder that ${what} is due today, ${when}.`]
        : [`Overdue: invoice ${d.number} was due on ${when}`, `${what.charAt(0).toUpperCase()}${what.slice(1)} was due on ${when}, ${days} ago, and we haven't received it yet.`];
  return {
    subject: `${subject} (${d.business})`.slice(0, 200),
    body: `Hi ${d.first_name?.trim() || "there"},\n\n${line} You can see the invoice and pay it here:\n${link}\n\nIf you've already paid, please ignore this email or reply with the payment details.\n\n${d.business}`,
    presentation: {
      intro: `Hi ${d.first_name?.trim() || "there"},\n\n${d.days < 0 ? "A payment is coming up." : d.days === 0 ? "A payment is due today." : "A payment is overdue."}`,
      details: [
        { label: "Invoice no.", value: d.number },
        { label: "Amount due", value: amount, emphasize: true },
        { label: "Date", value: when },
      ],
      button: { label: "Pay now", url: link },
      signoff: "Thanks,",
    } satisfies EmailPresentation,
  };
}

/**
 * The tick: emails clients payment reminders for unpaid invoices on the days the account picked (docs/DOCUMENTS.md
 * "Payment reminders"), from the account's own email, from 9 am in the account's time zone. Each is claimed before it's
 * sent, so it goes once; a failed send isn't retried. Do not disturb (email) is respected.
 */
export async function runInvoiceReminders(run: <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>, opts: { limit?: number; deps?: Parameters<typeof deliverMessage>[2]; origin?: string | null } = {}) {
  const appAddress = opts.origin ?? appOrigin();
  if (!appAddress) return { due: 0, sent: 0 };
  // Each account's links open on its own working domain, else the app's address.
  const originsFor = clientOriginsForRun(run, appAddress);
  const due = await run((tx) => tx.execute<DueReminder>(sql`select id, sub_account_id, contact_id, email, first_name, number, due_date::text as due_date, offset_days, days, amount, currency, business, part from app.document_reminders_due(${opts.limit ?? 25}::int)`));
  let sent = 0;
  for (const d of due) {
    try {
      const origin = (await originsFor(d.sub_account_id)).links ?? appAddress;
      const email = invoiceReminderEmail(d, documentLink(origin, d.id));
      const status = await run(async (tx) => {
        const [claim] = await tx.execute<{ ok: boolean }>(sql`select app.document_reminder_claim(${d.id}::uuid, ${d.due_date}::date, ${d.offset_days}::int, ${d.amount}::int) as ok`);
        if (!claim?.ok) return "skipped" as const;
        const [row] = await tx.execute<{ id: string | null }>(sql`select app.queue_system_email(${d.sub_account_id}::uuid, ${d.contact_id}::uuid, ${email.subject}, ${email.body}) as id`);
        if (!row?.id) return "failed" as const;
        return deliverMessage(tx, { messageId: row.id, subAccountId: d.sub_account_id, channel: "email", to: d.email, subject: email.subject, body: email.body, presentation: email.presentation }, opts.deps);
      });
      if (status === "sent") sent++;
    } catch (error) {
      console.error("invoice reminder failed", d.id, error);
    }
  }
  return { due: due.length, sent };
}

// ── Reminders to sign (docs/DOCUMENTS.md "Reminders to sign") ───────────────────────────────────────

type DueSignReminder = {
  id: string;
  sub_account_id: string;
  signer_id: string | null;
  contact_id: string;
  email: string;
  first_name: string | null;
  kind: DocumentKind;
  number: string;
  requires_signature: boolean;
  due_date: string | null;
  round: string;
  n: number;
  business: string;
};

/** "Reminder: please sign contract AGR-3 from ASR Media" */
export function signReminderEmail(d: Pick<DueSignReminder, "first_name" | "kind" | "number" | "requires_signature" | "due_date" | "business">, link: string) {
  const what = `${KIND_LABEL[d.kind].toLowerCase()} ${d.number}`;
  const verb = d.requires_signature ? "sign" : "accept";
  const by = d.due_date && d.kind !== "contract" ? ` It's open until ${longDate(d.due_date)}.` : "";
  const hi = `Hi ${d.first_name?.trim() || "there"},`;
  const line = `A friendly reminder that ${what} from ${d.business} is waiting for you to review and ${verb}.${by}`;
  return {
    subject: `Reminder: please ${verb} ${what} from ${d.business}`.slice(0, 200),
    body: `${hi}\n\n${line} You can open it here:\n${link}\n\nIf you have any questions, just reply to this email.\n\n${d.business}`,
    presentation: {
      intro: `${hi}\n\n${line}`,
      details: [
        { label: "Document", value: `${KIND_LABEL[d.kind]} ${d.number}` },
        ...(by ? [{ label: "Open until", value: longDate(d.due_date!) }] : []),
      ],
      button: { label: d.requires_signature ? "Review and sign" : "Review and accept", url: link },
      signoff: "Thanks,",
    } satisfies EmailPresentation,
  };
}

/**
 * The tick: emails the client and other signers who haven't answered a proposal, estimate or contract yet, every few
 * days up to a few times (the account's Document settings), from the account's own email, from 9 am in the account's
 * time zone. Each is claimed before it's sent, so it goes once; a failed send isn't retried. Do not disturb (email) is
 * respected.
 */
export async function runSignReminders(run: <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>, opts: { limit?: number; deps?: Parameters<typeof deliverMessage>[2]; origin?: string | null } = {}) {
  const appAddress = opts.origin ?? appOrigin();
  if (!appAddress) return { due: 0, sent: 0 };
  // Each account's links open on its own working domain, else the app's address.
  const originsFor = clientOriginsForRun(run, appAddress);
  const due = await run((tx) =>
    tx.execute<DueSignReminder>(
      sql`select id, sub_account_id, signer_id, contact_id, email, first_name, kind, number, requires_signature, due_date::text as due_date, round::text as round, n, business from app.document_sign_reminders_due(${opts.limit ?? 25}::int)`,
    ),
  );
  let sent = 0;
  for (const d of due) {
    try {
      const origin = (await originsFor(d.sub_account_id)).links ?? appAddress;
      const email = signReminderEmail(d, d.signer_id ? signerLink(origin, d.signer_id) : documentLink(origin, d.id));
      const status = await run(async (tx) => {
        const [claim] = await tx.execute<{ ok: boolean }>(sql`select app.document_sign_reminder_claim(${d.id}::uuid, ${d.signer_id}::uuid, ${d.round}::timestamptz, ${d.n}::int) as ok`);
        if (!claim?.ok) return "skipped" as const;
        const [row] = await tx.execute<{ id: string | null }>(sql`select app.queue_system_email(${d.sub_account_id}::uuid, ${d.contact_id}::uuid, ${email.subject}, ${email.body}) as id`);
        if (!row?.id) return "failed" as const;
        return deliverMessage(tx, { messageId: row.id, subAccountId: d.sub_account_id, channel: "email", to: d.email, subject: email.subject, body: email.body, presentation: email.presentation }, opts.deps);
      });
      if (status === "sent") sent++;
    } catch (error) {
      console.error("sign reminder failed", d.id, error);
    }
  }
  return { due: due.length, sent };
}

/** Reminders to sign sent for a document this round, oldest first (the team's document page). */
export async function documentSignReminders(tx: UserTx, documentId: string) {
  return tx
    .select({ id: billingDocumentSignReminders.id, signerId: billingDocumentSignReminders.signerId, n: billingDocumentSignReminders.n, sentAt: billingDocumentSignReminders.sentAt })
    .from(billingDocumentSignReminders)
    .innerJoin(billingDocuments, and(eq(billingDocuments.id, billingDocumentSignReminders.documentId), eq(billingDocuments.sentAt, billingDocumentSignReminders.round)))
    .where(eq(billingDocumentSignReminders.documentId, documentId))
    .orderBy(asc(billingDocumentSignReminders.sentAt));
}

export type { DocumentKind, DocumentStatus, PaymentMethod };

/**
 * The team's view of a recurring estimate or contract: what it bills, and the subscription it started (the latest one
 * the client began paying), if any.
 */
export async function documentRecurring(tx: UserTx, subAccountId: string, documentId: string) {
  const [r] = await tx.execute<{ recurring: DocumentRecurring | null }>(
    sql`select app.document_recurring(d) as recurring from public.billing_documents d where d.id = ${documentId} and d.sub_account_id = ${subAccountId}`,
  );
  const [sub] = await tx
    .select({ id: subscriptions.id, status: subscriptions.status, paidCount: subscriptions.paidCount, currentPeriodEnd: subscriptions.currentPeriodEnd })
    .from(subscriptions)
    .where(and(eq(subscriptions.subAccountId, subAccountId), eq(subscriptions.documentId, documentId), sql`${subscriptions.status} <> 'pending'`))
    .orderBy(descNullsLast(subscriptions.createdAt))
    .limit(1);
  return { recurring: r?.recurring ?? null, subscription: sub ?? null };
}
