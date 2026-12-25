import { sql } from "drizzle-orm";
import { boolean, check, date, foreignKey, index, integer, jsonb, pgTable, text, timestamp, unique, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { profiles, subAccounts } from "./tenancy";

const tenantColumns = {
  agencyId: uuid("agency_id").notNull(),
  subAccountId: uuid("sub_account_id").notNull(),
};

const timestamps = {
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
};

/** Who a document is for, copied from the contact and their company (editable while it's a draft). */
export type DocumentClient = {
  name?: string | null;
  companyName?: string | null;
  email?: string | null;
  phone?: string | null;
  gstin?: string | null;
  pan?: string | null;
  address?: string | null;
  stateCode?: string | null;
};

/** The business sending it, copied from the Business profile while the document is a draft. */
export type DocumentSeller = {
  businessName: string;
  legalName: string | null;
  gstin: string | null;
  address: string | null;
  stateCode: string | null;
  /** The company logo (tax_profiles.logo_url). Documents sent before it was copied show the account's logo of today. */
  logoUrl?: string | null;
  /** Contracts and proposals: the saved signature, stamp and signatory (billing_settings), as they were when it was last a draft. */
  signatureUrl?: string | null;
  stampUrl?: string | null;
  signerName?: string | null;
};

/**
 * One line: what the team typed (product, name, description, quantity, unit price before GST, GST rate) and what the
 * database worked out (amount, GST split). The unit price is per document: changing it doesn't touch the product.
 */
export type DocumentLine = {
  productId: string | null;
  name: string;
  description: string | null;
  hsnSac: string | null;
  qty: number;
  /** Before GST, in the smallest unit (paise). */
  unitPrice: number;
  /** GST percent (0 on non-GST documents). */
  rate: number;
  amount: number;
  cgst: number;
  sgst: number;
  igst: number;
  total: number;
  /** Proposals and estimates: the client ticks it or not ("selected": ticked to start); unticked, it isn't in the totals. */
  optional?: boolean;
  selected?: boolean;
  /** Proposals and estimates: the client picks the quantity, from 1 to maxQty (1000 when null). */
  qtyEditable?: boolean;
  maxQty?: number | null;
};

/** One part of an invoice's payment schedule: a share of the total (percent) due by a date. */
export type PaymentScheduleItem = { percent: number; dueDate: string; label?: string | null };

/** A field the client fills in when they accept or sign (docs/DOCUMENTS.md "Fields for the client"). */
export type DocumentField = { id: string; label: string; type: "text" | "long_text" | "date" | "number" | "checkbox" | "initials"; required: boolean };
/** The client's answers, by field id: text, a date (YYYY-MM-DD), a number as text, or true for a ticked box. */
export type DocumentFieldValues = Record<string, string | boolean>;

/**
 * An account's settings for proposals, estimates, contracts and invoices (docs/DOCUMENTS.md): bank details shown when
 * the client pays by bank transfer, default terms and contract text, and the number series (prefix and next number)
 * for each kind. GST and non-GST invoices have separate series.
 */
export const billingSettings = pgTable(
  "billing_settings",
  {
    subAccountId: uuid("sub_account_id").primaryKey(),
    agencyId: uuid("agency_id").notNull(),
    bankAccountName: text("bank_account_name"),
    bankAccountNumber: text("bank_account_number"),
    bankIfsc: text("bank_ifsc"),
    bankName: text("bank_name"),
    bankBranch: text("bank_branch"),
    upiId: text("upi_id"),
    /** Shown under the bank details ("Please share the UTR after paying"). */
    paymentNote: text("payment_note"),
    defaultTerms: text("default_terms"),
    /** The agreement text a new contract starts with. */
    defaultContract: text("default_contract"),
    proposalPrefix: text("proposal_prefix").notNull().default("PRO-"),
    proposalNext: integer("proposal_next").notNull().default(1),
    estimatePrefix: text("estimate_prefix").notNull().default("EST-"),
    estimateNext: integer("estimate_next").notNull().default(1),
    contractPrefix: text("contract_prefix").notNull().default("AGR-"),
    contractNext: integer("contract_next").notNull().default(1),
    invoicePrefix: text("invoice_prefix").notNull().default("INV-"),
    invoiceNext: integer("invoice_next").notNull().default(1),
    nonGstPrefix: text("non_gst_prefix").notNull().default("BILL-"),
    nonGstNext: integer("non_gst_next").notNull().default(1),
    /** Minimum digits in a number (0: as is, 3: INV-007). */
    numberPadding: integer("number_padding").notNull().default(0),
    /** Email clients about unpaid invoices around the due date (docs/DOCUMENTS.md "Payment reminders"). */
    remindersEnabled: boolean("reminders_enabled").notNull().default(false),
    /** Days from the due date to remind on: -3 is three days before, 0 the due date, 7 a week after. */
    reminderDays: integer("reminder_days").array().notNull().default(sql`'{-3,0,3,7}'::int[]`),
    /** Email whoever hasn't answered a proposal, estimate or contract yet (docs/DOCUMENTS.md "Reminders to sign"). */
    signRemindersEnabled: boolean("sign_reminders_enabled").notNull().default(false),
    /** Days between reminders (the first that many days after it was sent). */
    signReminderEvery: integer("sign_reminder_every").notNull().default(3),
    /** Reminders per person at most. */
    signReminderMax: integer("sign_reminder_max").notNull().default(3),
    /** Contracts: the business's saved signature and stamp (images), and who signs for it (docs/DOCUMENTS.md "Saved signature and stamp"). */
    signatureImageUrl: text("signature_image_url"),
    stampImageUrl: text("stamp_image_url"),
    defaultSignerName: text("default_signer_name"),
    /** How it looks (docs/DOCUMENTS.md "Styles"): 'editorial' or 'classic'; null: by kind, editorial for proposals and contracts. */
    style: text("style"),
    /** "#d45b43"; null: the Brand Kit's first colour. */
    accentColor: text("accent_color"),
    /** The line under the title; merge fields work, new proposals and contracts start with it. */
    subtitle: text("subtitle").default("for {{contact.name}}"),
    /** The city under the company name. */
    headerLocation: text("header_location"),
    ...timestamps,
  },
  (t) => [
    foreignKey({ name: "billing_settings_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    check(
      "billing_settings_look_check",
      sql`(${t.style} is null or ${t.style} in ('editorial', 'classic')) and (${t.accentColor} is null or ${t.accentColor} ~ '^#[0-9a-f]{6}$') and length(${t.subtitle}) <= 200 and length(${t.headerLocation}) <= 100`,
    ),
    check(
      "billing_settings_prefix_check",
      sql`${t.proposalPrefix} ~ '^[A-Za-z0-9/-]{0,10}$' and ${t.estimatePrefix} ~ '^[A-Za-z0-9/-]{0,10}$' and ${t.contractPrefix} ~ '^[A-Za-z0-9/-]{0,10}$' and ${t.invoicePrefix} ~ '^[A-Za-z0-9/-]{0,10}$' and ${t.nonGstPrefix} ~ '^[A-Za-z0-9/-]{0,10}$'`,
    ),
    check(
      "billing_settings_next_check",
      sql`${t.proposalNext} between 1 and 99999999 and ${t.estimateNext} between 1 and 99999999 and ${t.contractNext} between 1 and 99999999 and ${t.invoiceNext} between 1 and 99999999 and ${t.nonGstNext} between 1 and 99999999`,
    ),
    check("billing_settings_padding_check", sql`${t.numberPadding} between 0 and 6`),
    check(
      "billing_settings_reminder_days_check",
      sql`cardinality(${t.reminderDays}) between 1 and 9 and ${t.reminderDays} <@ '{-7,-3,-1,0,1,3,7,14,30}'::int[]`,
    ),
    check("billing_settings_sign_reminders_check", sql`${t.signReminderEvery} between 1 and 14 and ${t.signReminderMax} between 1 and 5`),
    check(
      "billing_settings_signing_check",
      sql`(${t.signatureImageUrl} is null or (${t.signatureImageUrl} ~* '^https://' and length(${t.signatureImageUrl}) <= 1000)) and (${t.stampImageUrl} is null or (${t.stampImageUrl} ~* '^https://' and length(${t.stampImageUrl}) <= 1000)) and (${t.defaultSignerName} is null or length(${t.defaultSignerName}) <= 120)`,
    ),
    check("billing_settings_ifsc_check", sql`${t.bankIfsc} is null or ${t.bankIfsc} ~ '^[A-Z]{4}0[A-Z0-9]{6}$'`),
    check(
      "billing_settings_lengths_check",
      sql`length(${t.bankAccountName}) <= 200 and length(${t.bankAccountNumber}) <= 40 and length(${t.bankName}) <= 200 and length(${t.bankBranch}) <= 200 and length(${t.upiId}) <= 100 and length(${t.paymentNote}) <= 1000 and length(${t.defaultTerms}) <= 20000 and length(${t.defaultContract}) <= 50000`,
    ),
  ],
);

/**
 * A proposal, estimate (sales order), contract or invoice sent to a client (docs/DOCUMENTS.md). Numbered from the
 * account's series when added (a number can be changed by hand; numbers are unique per kind). The client opens it on a
 * signed link (/doc/<token>), accepts, declines or signs it there; the team converts it to the next kind, records a
 * payment by bank transfer, or (with a payment link) the client pays online.
 */
export const billingDocuments = pgTable(
  "billing_documents",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    kind: text("kind").notNull(),
    /** Set by the database from the series when left empty. */
    number: text("number").notNull().default(""),
    title: text("title"),
    /** How it looks (docs/DOCUMENTS.md "Styles"): 'editorial' or 'classic'; null: Document settings'. */
    style: text("style"),
    /** "#d45b43"; null: Document settings'. */
    accentColor: text("accent_color"),
    /** The line under the title; merge fields work. */
    subtitle: text("subtitle"),
    /** The city under the company name; null: Document settings'. */
    headerLocation: text("header_location"),
    status: text("status").notNull().default("draft"),
    contactId: uuid("contact_id"),
    companyId: uuid("company_id"),
    /** The deal (opportunity) it was made for; what it's converted into keeps it. The key is in the custom migration. */
    dealId: uuid("deal_id"),
    client: jsonb("client").$type<DocumentClient>().notNull().default({}),
    seller: jsonb("seller").$type<DocumentSeller>().notNull().default(sql`'{}'::jsonb`),
    /** gst: CGST + SGST within the seller's state, IGST across states. non_gst: no tax lines. */
    gstMode: text("gst_mode").notNull().default("gst"),
    /** Two-digit GST state code (the client's state; the seller's own when unknown). */
    placeOfSupply: text("place_of_supply"),
    currency: text("currency").notNull().default("INR"),
    lines: jsonb("lines").$type<DocumentLine[]>().notNull().default([]),
    subtotal: integer("subtotal").notNull().default(0),
    cgst: integer("cgst").notNull().default(0),
    sgst: integer("sgst").notNull().default(0),
    igst: integer("igst").notNull().default(0),
    total: integer("total").notNull().default(0),
    issueDate: date("issue_date").notNull().default(sql`(now() at time zone 'Asia/Kolkata')::date`),
    /** Invoices: pay by. Proposals and estimates: valid until. */
    dueDate: date("due_date"),
    /** Proposal / contract text (Markdown or plain text; docs/DOCUMENTS.md "Formatting"). */
    body: text("body"),
    notes: text("notes"),
    terms: text("terms"),
    /** Show the account's bank details for paying by transfer. */
    showBankDetails: boolean("show_bank_details").notNull().default(true),
    /** Offer a Razorpay payment link on the document. */
    paymentLink: boolean("payment_link").notNull().default(false),
    /** The client must sign (contracts always do). */
    requiresSignature: boolean("requires_signature").notNull().default(false),
    /** Fields the client fills in when answering, and their answers (docs/DOCUMENTS.md "Fields for the client"). */
    fields: jsonb("fields").$type<DocumentField[]>().notNull().default([]),
    fieldValues: jsonb("field_values").$type<DocumentFieldValues>().notNull().default({}),
    /** The account signs it too (docs/DOCUMENTS.md "More signers and countersigning"). */
    countersign: boolean("countersign").notNull().default(false),
    countersignedBy: uuid("countersigned_by").references(() => profiles.id, { onDelete: "set null" }),
    countersignerName: text("countersigner_name"),
    countersignature: text("countersignature"),
    countersignedAt: timestamp("countersigned_at", { withTimezone: true }),
    sourceDocumentId: uuid("source_document_id"),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    viewedAt: timestamp("viewed_at", { withTimezone: true }),
    /** Accepted, signed or declined by the client on the document's page. */
    respondedAt: timestamp("responded_at", { withTimezone: true }),
    signerName: text("signer_name"),
    /** The drawn signature: "signature:v1:" and an SVG path (as on forms). */
    signature: text("signature"),
    signerIp: text("signer_ip"),
    declineReason: text("decline_reason"),
    paidAt: timestamp("paid_at", { withTimezone: true }),
    paidAmount: integer("paid_amount"),
    paymentMethod: text("payment_method"),
    paymentReference: text("payment_reference"),
    /** Email the client their copy (a paid invoice made by an online payment); emailedAt once it went. */
    autoEmail: boolean("auto_email").notNull().default(false),
    emailedAt: timestamp("emailed_at", { withTimezone: true }),
    /** A subscription charge's invoice: the charge (order) it's for (docs/DOCUMENTS.md "Recurring estimates"). */
    orderId: uuid("order_id"),
    /** Invoices: split the total into parts due by dates (docs/DOCUMENTS.md "Partial payments and schedules"). */
    paymentSchedule: jsonb("payment_schedule").$type<PaymentScheduleItem[] | null>(),
    /** Invoices: send the account's payment reminders for this one (docs/DOCUMENTS.md "Payment reminders"). */
    reminders: boolean("reminders").notNull().default(true),
    /** An invoice made by a recurring invoice (docs/DOCUMENTS.md "Recurring invoices"); the key is in the custom migration. */
    recurringId: uuid("recurring_id"),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [
    foreignKey({ name: "billing_documents_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    // The contact, company, deal and source-document keys are in the custom migration (ON DELETE SET NULL of one column).
    unique("billing_documents_id_sub_account_key").on(t.id, t.subAccountId),
    uniqueIndex("billing_documents_number_key").on(t.subAccountId, t.kind, sql`lower(${t.number})`),
    index("billing_documents_sub_account_idx").on(t.subAccountId, t.kind, t.createdAt.desc()),
    index("billing_documents_contact_idx").on(t.contactId),
    index("billing_documents_deal_idx").on(t.dealId),
    index("billing_documents_source_idx").on(t.sourceDocumentId),
    index("billing_documents_recurring_idx").on(t.recurringId),
    check(
      "billing_documents_look_check",
      sql`(${t.style} is null or ${t.style} in ('editorial', 'classic')) and (${t.accentColor} is null or ${t.accentColor} ~ '^#[0-9a-f]{6}$') and length(${t.subtitle}) <= 200 and length(${t.headerLocation}) <= 100`,
    ),
    check("billing_documents_kind_check", sql`${t.kind} in ('proposal', 'estimate', 'contract', 'invoice')`),
    check(
      "billing_documents_status_check",
      sql`${t.status} in ('draft', 'sent', 'viewed', 'accepted', 'declined', 'signed', 'paid', 'void')`,
    ),
    check("billing_documents_gst_mode_check", sql`${t.gstMode} in ('gst', 'non_gst')`),
    check("billing_documents_number_check", sql`length(btrim(${t.number})) between 1 and 30`),
    check("billing_documents_pos_check", sql`${t.placeOfSupply} is null or ${t.placeOfSupply} ~ '^[0-9]{2}$'`),
    check("billing_documents_currency_check", sql`${t.currency} ~ '^[A-Z]{3}$'`),
    check("billing_documents_lines_check", sql`jsonb_typeof(${t.lines}) = 'array' and jsonb_array_length(${t.lines}) <= 100`),
    check(
      "billing_documents_schedule_check",
      sql`${t.paymentSchedule} is null or (jsonb_typeof(${t.paymentSchedule}) = 'array' and jsonb_array_length(${t.paymentSchedule}) between 2 and 12)`,
    ),
    check("billing_documents_payment_method_check", sql`${t.paymentMethod} is null or ${t.paymentMethod} in ('bank', 'upi', 'cash', 'cheque', 'razorpay', 'other')`),
    check(
      "billing_documents_lengths_check",
      sql`length(${t.title}) <= 200 and length(${t.body}) <= 50000 and length(${t.notes}) <= 5000 and length(${t.terms}) <= 20000 and length(${t.signerName}) <= 120 and length(${t.signature}) <= 5000 and length(${t.declineReason}) <= 1000 and length(${t.paymentReference}) <= 200`,
    ),
    check("billing_documents_countersign_check", sql`length(${t.countersignerName}) <= 120 and length(${t.countersignature}) <= 5000`),
    check(
      "billing_documents_fields_check",
      sql`jsonb_typeof(${t.fields}) = 'array' and jsonb_array_length(${t.fields}) <= 20 and jsonb_typeof(${t.fieldValues}) = 'object'`,
    ),
  ],
);

/**
 * More people who sign a document besides its client (docs/DOCUMENTS.md "More signers and countersigning"): contacts of
 * the account, each with their own link. The team adds and removes them; only the server's link functions sign.
 */
export const billingDocumentSigners = pgTable(
  "billing_document_signers",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    documentId: uuid("document_id").notNull(),
    /** Cleared (only this column) if the contact is deleted; the key is in the custom migration. */
    contactId: uuid("contact_id"),
    /** The name shown on the document (from the contact when added). */
    name: text("name").notNull(),
    position: integer("position").notNull().default(0),
    signedAt: timestamp("signed_at", { withTimezone: true }),
    signerName: text("signer_name"),
    /** "signature:v1:" and an SVG path (as on forms). */
    signature: text("signature"),
    signerIp: text("signer_ip"),
    ...timestamps,
  },
  (t) => [
    foreignKey({ name: "billing_document_signers_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    foreignKey({ name: "billing_document_signers_document_fk", columns: [t.documentId, t.subAccountId], foreignColumns: [billingDocuments.id, billingDocuments.subAccountId] }).onDelete("cascade"),
    unique("billing_document_signers_contact_key").on(t.documentId, t.contactId),
    index("billing_document_signers_document_idx").on(t.documentId, t.position),
    index("billing_document_signers_contact_idx").on(t.contactId),
    check("billing_document_signers_lengths_check", sql`length(btrim(${t.name})) between 1 and 120 and length(${t.signerName}) <= 120 and length(${t.signature}) <= 5000 and length(${t.signerIp}) <= 64`),
  ],
);

/**
 * Payments received for an invoice (docs/DOCUMENTS.md "Partial payments and schedules"): recorded by the team (bank
 * transfer, UPI, cash, cheque) or made online (the order). The invoice turns paid once they add up to its total.
 */
export const billingDocumentPayments = pgTable(
  "billing_document_payments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    documentId: uuid("document_id").notNull(),
    /** Paise. */
    amount: integer("amount").notNull(),
    method: text("method").notNull(),
    reference: text("reference"),
    paidAt: timestamp("paid_at", { withTimezone: true }).notNull().defaultNow(),
    /** An online payment: its order (once per order). */
    orderId: uuid("order_id"),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "billing_document_payments_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    foreignKey({ name: "billing_document_payments_document_fk", columns: [t.documentId, t.subAccountId], foreignColumns: [billingDocuments.id, billingDocuments.subAccountId] }).onDelete("cascade"),
    index("billing_document_payments_document_idx").on(t.documentId, t.paidAt),
    uniqueIndex("billing_document_payments_order_key").on(t.orderId).where(sql`${t.orderId} is not null`),
    check("billing_document_payments_amount_check", sql`${t.amount} > 0`),
    check("billing_document_payments_method_check", sql`${t.method} in ('bank', 'upi', 'cash', 'cheque', 'razorpay', 'other')`),
    check("billing_document_payments_reference_check", sql`length(${t.reference}) <= 200`),
  ],
);

/**
 * Payment reminders emailed for an invoice (docs/DOCUMENTS.md "Payment reminders"): one per due date and day, so a
 * reminder is never sent twice. Added by the jobs tick only.
 */
export const billingDocumentReminders = pgTable(
  "billing_document_reminders",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    documentId: uuid("document_id").notNull(),
    /** The invoice's due date, or the schedule part's, the reminder was about. */
    dueDate: date("due_date").notNull(),
    /** Days from the due date (-3: three days before). */
    offsetDays: integer("offset_days").notNull(),
    /** What was due when it was sent (paise). */
    amount: integer("amount").notNull(),
    sentAt: timestamp("sent_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "billing_document_reminders_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    foreignKey({ name: "billing_document_reminders_document_fk", columns: [t.documentId, t.subAccountId], foreignColumns: [billingDocuments.id, billingDocuments.subAccountId] }).onDelete("cascade"),
    uniqueIndex("billing_document_reminders_key").on(t.documentId, t.dueDate, t.offsetDays),
    check("billing_document_reminders_offset_check", sql`${t.offsetDays} between -30 and 90`),
  ],
);

/**
 * Reminders to sign emailed for a proposal, estimate or contract (docs/DOCUMENTS.md "Reminders to sign"): one per person
 * (the client, or another signer), round (when it was sent) and number, so none goes twice. Added by the jobs tick only.
 */
export const billingDocumentSignReminders = pgTable(
  "billing_document_sign_reminders",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    documentId: uuid("document_id").notNull(),
    /** The other signer reminded (null: the client). */
    signerId: uuid("signer_id").references(() => billingDocumentSigners.id, { onDelete: "cascade" }),
    /** When the document was sent (sending it again after a decline starts a new round). */
    round: timestamp("round", { withTimezone: true }).notNull(),
    /** 1 for the first reminder. */
    n: integer("n").notNull(),
    sentAt: timestamp("sent_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "billing_document_sign_reminders_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    foreignKey({ name: "billing_document_sign_reminders_document_fk", columns: [t.documentId, t.subAccountId], foreignColumns: [billingDocuments.id, billingDocuments.subAccountId] }).onDelete("cascade"),
    unique("billing_document_sign_reminders_key").on(t.documentId, t.signerId, t.round, t.n).nullsNotDistinct(),
    check("billing_document_sign_reminders_n_check", sql`${t.n} between 1 and 5`),
  ],
);

/** A template's schedule part: a share of the total due a number of days after the document's date. */
export type TemplateScheduleItem = { percent: number; days: number; label?: string | null };

/**
 * Reusable starting points for documents (docs/DOCUMENTS.md "Templates"): a proposal, estimate, contract or invoice's
 * lines, text and settings, without a client, number or dates. A new document from a template copies them, with
 * merge fields filled for its contact.
 */
export const billingDocumentTemplates = pgTable(
  "billing_document_templates",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    kind: text("kind").notNull(),
    name: text("name").notNull(),
    title: text("title"),
    /** How it looks (docs/DOCUMENTS.md "Styles"): 'editorial' or 'classic'; null: Document settings'. */
    style: text("style"),
    /** "#d45b43"; null: Document settings'. */
    accentColor: text("accent_color"),
    /** The line under the title; merge fields work; null: Document settings'. */
    subtitle: text("subtitle"),
    /** The city under the company name; null: Document settings'. */
    headerLocation: text("header_location"),
    gstMode: text("gst_mode").notNull().default("gst"),
    lines: jsonb("lines").$type<DocumentLine[]>().notNull().default([]),
    fields: jsonb("fields").$type<DocumentField[]>().notNull().default([]),
    body: text("body"),
    notes: text("notes"),
    terms: text("terms"),
    showBankDetails: boolean("show_bank_details").notNull().default(true),
    paymentLink: boolean("payment_link").notNull().default(false),
    requiresSignature: boolean("requires_signature").notNull().default(false),
    /** Due (invoices) or valid until (proposals, estimates) this many days after the document's date. */
    dueDays: integer("due_days"),
    /** Invoices: the payment schedule, by days after the document's date. */
    paymentSchedule: jsonb("payment_schedule").$type<TemplateScheduleItem[] | null>(),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [
    foreignKey({ name: "billing_document_templates_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    uniqueIndex("billing_document_templates_name_key").on(t.subAccountId, sql`lower(${t.name})`),
    check(
      "billing_document_templates_look_check",
      sql`(${t.style} is null or ${t.style} in ('editorial', 'classic')) and (${t.accentColor} is null or ${t.accentColor} ~ '^#[0-9a-f]{6}$') and length(${t.subtitle}) <= 200 and length(${t.headerLocation}) <= 100`,
    ),
    check("billing_document_templates_kind_check", sql`${t.kind} in ('proposal', 'estimate', 'contract', 'invoice')`),
    check("billing_document_templates_gst_mode_check", sql`${t.gstMode} in ('gst', 'non_gst')`),
    check("billing_document_templates_name_check", sql`length(btrim(${t.name})) between 1 and 80`),
    check("billing_document_templates_due_days_check", sql`${t.dueDays} is null or ${t.dueDays} between 0 and 365`),
    check("billing_document_templates_lines_check", sql`jsonb_typeof(${t.lines}) = 'array' and jsonb_array_length(${t.lines}) <= 100`),
    check("billing_document_templates_fields_check", sql`jsonb_typeof(${t.fields}) = 'array' and jsonb_array_length(${t.fields}) <= 20`),
    check(
      "billing_document_templates_schedule_check",
      sql`${t.paymentSchedule} is null or (${t.kind} = 'invoice' and jsonb_typeof(${t.paymentSchedule}) = 'array' and jsonb_array_length(${t.paymentSchedule}) between 2 and 12)`,
    ),
    check(
      "billing_document_templates_lengths_check",
      sql`length(${t.title}) <= 200 and length(${t.body}) <= 50000 and length(${t.notes}) <= 5000 and length(${t.terms}) <= 20000`,
    ),
  ],
);

/**
 * Recurring invoices (docs/DOCUMENTS.md "Recurring invoices"): an invoice template sent to one client on a schedule.
 * The jobs tick makes each invoice on its date (dated that day, numbered from the series) and emails it.
 */
export const billingRecurringInvoices = pgTable(
  "billing_recurring_invoices",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    /** The invoice template each one is made from (its lines and text at the time); keys in the custom migration. */
    templateId: uuid("template_id").notNull(),
    contactId: uuid("contact_id").notNull(),
    /** The client's details, copied from the contact and their company (updated with "Update client from contact"). */
    client: jsonb("client").$type<DocumentClient>().notNull().default({}),
    companyId: uuid("company_id"),
    every: integer("every").notNull().default(1),
    unit: text("unit").notNull().default("month"),
    /** The first invoice's date; the nth is this plus n periods (so month ends don't drift). */
    startOn: date("start_on").notNull(),
    nextOn: date("next_on").notNull(),
    /** Invoices made so far. */
    count: integer("count").notNull().default(0),
    /** Stop after this many invoices (null: until stopped). */
    maxCount: integer("max_count"),
    /** Email each invoice to the client (otherwise it's left as a draft to check and send). */
    autoSend: boolean("auto_send").notNull().default(true),
    status: text("status").notNull().default("active"),
    lastDocumentId: uuid("last_document_id"),
    lastError: text("last_error"),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [
    foreignKey({ name: "billing_recurring_invoices_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    index("billing_recurring_invoices_due_idx").on(t.nextOn).where(sql`${t.status} = 'active'`),
    index("billing_recurring_invoices_sub_account_idx").on(t.subAccountId, t.createdAt.desc()),
    index("billing_recurring_invoices_template_idx").on(t.templateId),
    index("billing_recurring_invoices_contact_idx").on(t.contactId),
    check("billing_recurring_invoices_every_check", sql`${t.every} between 1 and 12`),
    check("billing_recurring_invoices_unit_check", sql`${t.unit} in ('week', 'month', 'year')`),
    check("billing_recurring_invoices_status_check", sql`${t.status} in ('active', 'paused', 'ended')`),
    check("billing_recurring_invoices_count_check", sql`${t.count} >= 0 and (${t.maxCount} is null or ${t.maxCount} between 1 and 120)`),
  ],
);
