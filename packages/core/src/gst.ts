import { agencies, agencyBillingProfiles, agencyInvoices, creditNotes, invoices, platformTaxProfile, subAccounts, taxProfiles, type InvoiceBuyer, type UserTx } from "@asr/db";
import { and, desc, eq, sql } from "drizzle-orm";
import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { isPermissionDenied, UserFacingError } from "./errors";
import { GST_STATES } from "./gst-states";
import { descNullsLast } from "./sql-order";

export { GST_STATES, stateName } from "./gst-states";

/**
 * GST for client accounts (docs/PAYMENTS.md "GST invoices"): the account's GST details (Business
 * profile), and the tax invoices the database issues when a GST order is paid.
 */

/** "ABC" from "ABC Fitness": the first three letters of the name (INV when it has none). */
export function defaultInvoicePrefix(name: string) {
  const letters = name.toUpperCase().replace(/[^A-Z]/g, "");
  return letters.length ? letters.slice(0, 3) : "INV";
}

/** "2026-27": India's financial year (April to March) for a date. */
export function financialYear(at: Date = new Date()) {
  const ist = new Date(at.getTime() + 5.5 * 3600_000);
  const y = ist.getUTCFullYear();
  const start = ist.getUTCMonth() >= 3 ? y : y - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, "0")}`;
}

const GSTIN = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
const GSTIN_CHARS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";

/** A GSTIN's format, state code and check digit. */
export function isValidGstin(gstin: string) {
  if (!GSTIN.test(gstin) || !GST_STATES[gstin.slice(0, 2)]) return false;
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const v = GSTIN_CHARS.indexOf(gstin[i]!) * (i % 2 ? 2 : 1);
    sum += Math.floor(v / 36) + (v % 36);
  }
  return GSTIN_CHARS[(36 - (sum % 36)) % 36] === gstin[14];
}

const blankNull = (v: unknown) => (typeof v === "string" && v.trim() === "" ? null : v);

const gstinField = z.preprocess(
  (v) => (typeof v === "string" ? blankNull(v.replace(/\s/g, "").toUpperCase()) : v),
  z.string().refine(isValidGstin, "That GSTIN doesn't look right").nullable(),
);

export const taxProfileInput = z.object({
  gstin: gstinField,
  legalName: z.preprocess(blankNull, z.string().trim().max(200).nullable()),
  address: z.preprocess(blankNull, z.string().trim().max(500).nullable()),
  hsnSac: z.preprocess(blankNull, z.string().trim().regex(/^[0-9]{4,8}$/, "HSN/SAC is 4 to 8 digits").nullable()),
  gstRate: z.coerce.number().int().min(1, "Between 1 and 40").max(40, "Between 1 and 40").default(18),
  invoicePrefix: z.preprocess(
    (v) => (typeof v === "string" ? v.trim().toUpperCase() : v),
    z.string().regex(/^[A-Z0-9]{1,3}$/, "1 to 3 letters or numbers (GST invoice numbers can be at most 16 characters)"),
  ),
  /** Email buyers their invoice and credit notes (left as it is when not given). */
  emailBuyers: z.boolean().optional(),
}).superRefine((d, ctx) => {
  if (d.gstin && !d.legalName) ctx.addIssue({ code: "custom", path: ["legalName"], message: "Enter the legal name on your GST registration" });
  if (d.gstin && !d.address) ctx.addIssue({ code: "custom", path: ["address"], message: "Enter your registered address" });
});

export type TaxProfile = z.infer<typeof taxProfileInput> & { complete: boolean; nextNumber: string; logoUrl: string | null; logoUrlDark: string | null };

/** The account's GST details, or the defaults (prefix from the account name) when not saved yet. */
export async function getTaxProfile(tx: UserTx, subAccountId: string): Promise<TaxProfile> {
  const [row] = await tx.select().from(taxProfiles).where(eq(taxProfiles.subAccountId, subAccountId));
  const [acct] = await tx.select({ name: subAccounts.name }).from(subAccounts).where(eq(subAccounts.id, subAccountId));
  const fy = financialYear();
  const [last] = await tx
    .select({ seq: invoices.seq })
    .from(invoices)
    .where(and(eq(invoices.subAccountId, subAccountId), eq(invoices.fy, fy)))
    .orderBy(desc(invoices.seq))
    .limit(1)
    .catch(() => [] as { seq: number }[]);
  const p = {
    gstin: row?.gstin ?? null,
    legalName: row?.legalName ?? null,
    address: row?.address ?? null,
    hsnSac: row?.hsnSac ?? null,
    gstRate: row?.gstRate ?? 18,
    invoicePrefix: row?.invoicePrefix ?? defaultInvoicePrefix(acct?.name ?? ""),
    emailBuyers: row?.emailBuyers ?? true,
  };
  const logo = row?.logoUrl && /^https:\/\//i.test(row.logoUrl) ? row.logoUrl : null;
  const logoDark = row?.logoUrlDark && /^https:\/\//i.test(row.logoUrlDark) ? row.logoUrlDark : null;
  return { ...p, logoUrl: logo, logoUrlDark: logoDark, complete: !!(p.gstin && p.legalName && p.address), nextNumber: `${p.invoicePrefix}/${fy}/${String((last?.seq ?? 0) + 1).padStart(4, "0")}` };
}

/**
 * The company logo on this account's emails (https), or none. variant "dark": the optional version for dark
 * backgrounds (light text) that mail apps show in dark mode. Returns the previous URL.
 */
export async function setSubAccountLogo(tx: UserTx, scope: { agencyId: string; subAccountId: string }, logoUrl: string | null, variant: "light" | "dark" = "light"): Promise<string | null> {
  if (logoUrl !== null && !/^https:\/\//i.test(logoUrl.trim())) throw new UserFacingError("The logo must be an https:// address.");
  const url = logoUrl?.trim() || null;
  const field = variant === "dark" ? { logoUrlDark: url } : { logoUrl: url };
  const [acct] = await tx.select({ name: subAccounts.name }).from(subAccounts).where(eq(subAccounts.id, scope.subAccountId));
  const [before] = await tx.select({ logoUrl: taxProfiles.logoUrl, logoUrlDark: taxProfiles.logoUrlDark }).from(taxProfiles).where(eq(taxProfiles.subAccountId, scope.subAccountId));
  try {
    await tx
      .insert(taxProfiles)
      .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, invoicePrefix: defaultInvoicePrefix(acct?.name ?? ""), ...field })
      .onConflictDoUpdate({ target: taxProfiles.subAccountId, set: field });
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("You don't have permission to change the business profile.");
    throw error;
  }
  return (variant === "dark" ? before?.logoUrlDark : before?.logoUrl) ?? null;
}

export async function saveTaxProfile(tx: UserTx, scope: { agencyId: string; subAccountId: string }, input: z.input<typeof taxProfileInput>) {
  const d = taxProfileInput.parse(input);
  try {
    await tx
      .insert(taxProfiles)
      .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, ...d })
      .onConflictDoUpdate({ target: taxProfiles.subAccountId, set: { ...d } });
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("You don't have permission to change the business profile.");
    throw error;
  }
}

// ── ASR's own GST details and agency billing (B2B) ────────────────────────────────

/** ASR's GST details for its invoices to agencies (only the platform owner can read the saved row). */
export async function getPlatformTaxProfile(tx: UserTx): Promise<TaxProfile> {
  const [row] = await tx.select().from(platformTaxProfile).where(eq(platformTaxProfile.id, 1));
  const fy = financialYear();
  const [last] = await tx
    .select({ seq: agencyInvoices.seq })
    .from(agencyInvoices)
    .where(eq(agencyInvoices.fy, fy))
    .orderBy(desc(agencyInvoices.seq))
    .limit(1);
  const p = {
    gstin: row?.gstin ?? null,
    legalName: row?.legalName ?? null,
    address: row?.address ?? null,
    hsnSac: row?.hsnSac ?? null,
    gstRate: row?.gstRate ?? 18,
    invoicePrefix: row?.invoicePrefix ?? "ASR",
  };
  return { ...p, logoUrl: null, logoUrlDark: null, complete: !!(p.gstin && p.legalName && p.address), nextNumber: `${p.invoicePrefix}/${fy}/${String((last?.seq ?? 0) + 1).padStart(4, "0")}` };
}

export async function savePlatformTaxProfile(tx: UserTx, input: z.input<typeof taxProfileInput>) {
  const d = taxProfileInput.parse(input);
  try {
    await tx.insert(platformTaxProfile).values({ id: 1, ...d }).onConflictDoUpdate({ target: platformTaxProfile.id, set: { ...d } });
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("Only the platform owner can change ASR's GST details.");
    throw error;
  }
}

/**
 * What an agency owner fills in when subscribing to a plan: the business name, the state (place
 * of supply) and the GSTIN if registered. With a GSTIN, the state comes from it and the address
 * is needed for a B2B invoice.
 */
export const agencyBillingInput = z
  .object({
    legalName: z.string().trim().min(1, "Enter your business name").max(200),
    gstin: gstinField,
    stateCode: z.preprocess(blankNull, z.string().nullable()),
    address: z.preprocess(blankNull, z.string().trim().max(500).nullable()),
  })
  .transform((d) => ({ ...d, stateCode: d.gstin ? d.gstin.slice(0, 2) : d.stateCode }))
  .superRefine((d, ctx) => {
    if (!d.stateCode || !GST_STATES[d.stateCode]) ctx.addIssue({ code: "custom", path: ["stateCode"], message: "Choose your state" });
    if (d.gstin && !d.address) ctx.addIssue({ code: "custom", path: ["address"], message: "Enter your registered address (it goes on your GST invoice)" });
  });

export type AgencyBillingProfile = { legalName: string; gstin: string | null; stateCode: string; address: string | null };

export async function getAgencyBillingProfile(tx: UserTx, agencyId: string): Promise<AgencyBillingProfile | null> {
  const [r] = await tx
    .select({ legalName: agencyBillingProfiles.legalName, gstin: agencyBillingProfiles.gstin, stateCode: agencyBillingProfiles.stateCode, address: agencyBillingProfiles.address })
    .from(agencyBillingProfiles)
    .where(eq(agencyBillingProfiles.agencyId, agencyId));
  return r ?? null;
}

export async function saveAgencyBillingProfile(tx: UserTx, agencyId: string, input: z.input<typeof agencyBillingInput>) {
  const d = agencyBillingInput.parse(input);
  const values = { legalName: d.legalName, gstin: d.gstin, stateCode: d.stateCode!, address: d.address };
  try {
    await tx.insert(agencyBillingProfiles).values({ agencyId, ...values }).onConflictDoUpdate({ target: agencyBillingProfiles.agencyId, set: values });
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("Only agency owners can change billing details.");
    throw error;
  }
}

/** ASR's invoices to this agency (owners), newest first. */
export async function listAgencyInvoices(tx: UserTx, agencyId: string, limit = 120) {
  return tx
    .select({ id: agencyInvoices.id, number: agencyInvoices.number, issuedAt: agencyInvoices.issuedAt, plan: agencyInvoices.plan, total: agencyInvoices.total, currency: agencyInvoices.currency })
    .from(agencyInvoices)
    .where(eq(agencyInvoices.agencyId, agencyId))
    .orderBy(descNullsLast(agencyInvoices.issuedAt))
    .limit(Math.min(limit, 1000));
}

/** Every invoice ASR has issued to agencies (platform owner, for GST returns). */
export async function listAllAgencyInvoices(tx: UserTx, limit = 500) {
  return tx
    .select({
      id: agencyInvoices.id,
      agencyId: agencyInvoices.agencyId,
      agencyName: agencies.name,
      number: agencyInvoices.number,
      issuedAt: agencyInvoices.issuedAt,
      buyer: agencyInvoices.buyer,
      placeOfSupply: agencyInvoices.placeOfSupply,
      taxable: agencyInvoices.taxable,
      cgst: agencyInvoices.cgst,
      sgst: agencyInvoices.sgst,
      igst: agencyInvoices.igst,
      total: agencyInvoices.total,
    })
    .from(agencyInvoices)
    .innerJoin(agencies, eq(agencies.id, agencyInvoices.agencyId))
    .orderBy(descNullsLast(agencyInvoices.issuedAt))
    .limit(Math.min(limit, 2000));
}

/** One of ASR's invoices to an agency (its owners; the platform owner can open any, without agencyId). */
export async function getAgencyInvoice(tx: UserTx, invoiceId: string, agencyId?: string): Promise<Invoice | null> {
  if (!/^[0-9a-f-]{36}$/i.test(invoiceId)) return null;
  const [r] = await tx
    .select()
    .from(agencyInvoices)
    .where(agencyId ? and(eq(agencyInvoices.agencyId, agencyId), eq(agencyInvoices.id, invoiceId)) : eq(agencyInvoices.id, invoiceId));
  return r
    ? { id: r.id, number: r.number, issuedAt: r.issuedAt, seller: r.seller, buyer: r.buyer, placeOfSupply: r.placeOfSupply, lines: r.lines, currency: r.currency, taxable: r.taxable, cgst: r.cgst, sgst: r.sgst, igst: r.igst, total: r.total }
    : null;
}

// ── Invoices ────────────────────────────────────────────────────────────────────────

export type InvoiceLine = { name: string; hsnSac: string | null; rate: number; taxable: number; cgst: number; sgst: number; igst: number; total: number };
export type Invoice = {
  id: string;
  number: string;
  issuedAt: Date;
  seller: { legalName: string; gstin: string; address: string; stateCode: string; businessName: string };
  buyer: InvoiceBuyer;
  placeOfSupply: string;
  lines: InvoiceLine[];
  currency: string;
  taxable: number;
  cgst: number;
  sgst: number;
  igst: number;
  total: number;
};

export async function listInvoices(tx: UserTx, subAccountId: string, limit = 200) {
  return tx
    .select({ id: invoices.id, orderId: invoices.orderId, number: invoices.number, issuedAt: invoices.issuedAt, total: invoices.total, currency: invoices.currency })
    .from(invoices)
    .where(eq(invoices.subAccountId, subAccountId))
    .orderBy(descNullsLast(invoices.issuedAt))
    .limit(Math.min(limit, 1000));
}

export async function getInvoice(tx: UserTx, subAccountId: string, invoiceId: string): Promise<Invoice | null> {
  if (!/^[0-9a-f-]{36}$/i.test(invoiceId)) return null;
  const [r] = await tx.select().from(invoices).where(and(eq(invoices.subAccountId, subAccountId), eq(invoices.id, invoiceId)));
  return r ? { ...r, seller: r.seller, buyer: r.buyer, lines: r.lines } : null;
}

/** Payments → Orders → Issue invoice (orders paid before the business profile was complete). */
export async function requestInvoice(tx: UserTx, orderId: string) {
  try {
    const [r] = await tx.execute<{ id: string | null }>(sql`select app.request_invoice(${orderId}) as id`);
    if (!r?.id) throw new UserFacingError("No invoice: fill in GSTIN, legal name and address in Business profile, and tick GST on the product.");
    return r.id;
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("You don't have permission to issue invoices.");
    throw error;
  }
}

// ── Credit notes ────────────────────────────────────────────────────────────────────

/** A GST credit note for a refund (issued by the database; docs/PAYMENTS.md "Credit notes"). */
export type CreditNote = Invoice & {
  invoiceId: string;
  refundId: string;
  invoiceNumber: string;
  invoiceDate: Date;
  reason: string | null;
  cancelledAt: Date | null;
};

export async function listCreditNotes(tx: UserTx, subAccountId: string, limit = 500) {
  return tx
    .select({
      id: creditNotes.id,
      invoiceId: creditNotes.invoiceId,
      refundId: creditNotes.refundId,
      number: creditNotes.number,
      issuedAt: creditNotes.issuedAt,
      total: creditNotes.total,
      currency: creditNotes.currency,
      cancelledAt: creditNotes.cancelledAt,
    })
    .from(creditNotes)
    .where(eq(creditNotes.subAccountId, subAccountId))
    .orderBy(descNullsLast(creditNotes.issuedAt))
    .limit(Math.min(limit, 1000));
}

export async function getCreditNote(tx: UserTx, subAccountId: string, creditNoteId: string): Promise<CreditNote | null> {
  if (!/^[0-9a-f-]{36}$/i.test(creditNoteId)) return null;
  const [r] = await tx.select().from(creditNotes).where(and(eq(creditNotes.subAccountId, subAccountId), eq(creditNotes.id, creditNoteId)));
  return r ?? null;
}

/** Payments → Orders → Issue credit note (refunds made before the order had its invoice). */
export async function requestCreditNote(tx: UserTx, refundId: string) {
  try {
    const [r] = await tx.execute<{ id: string | null }>(sql`select app.request_credit_note(${refundId}) as id`);
    if (!r?.id) throw new UserFacingError("No credit note: the refund needs to have gone through, and the order needs a tax invoice first.");
    return r.id;
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("You don't have permission to issue credit notes.");
    throw error;
  }
}

type InvoiceRow = {
  id: string;
  number: string;
  issued_at: Date | string;
  seller: Invoice["seller"];
  buyer: Invoice["buyer"];
  place_of_supply: string;
  lines: InvoiceLine[];
  currency: string;
  taxable: number;
  cgst: number;
  sgst: number;
  igst: number;
  total: number;
};

/** The buyer's copy, after the signed link was checked (withService). */
export async function getInvoiceForBuyer(service: UserTx, token: string): Promise<Invoice | null> {
  const id = verifyInvoiceToken(token);
  if (!id) return null;
  const [r] = await service.execute<InvoiceRow>(sql`select * from app.get_invoice(${id})`);
  if (!r) return null;
  return {
    id: r.id,
    number: r.number,
    issuedAt: new Date(r.issued_at),
    seller: r.seller,
    buyer: r.buyer,
    placeOfSupply: r.place_of_supply,
    lines: r.lines,
    currency: r.currency,
    taxable: r.taxable,
    cgst: r.cgst,
    sgst: r.sgst,
    igst: r.igst,
    total: r.total,
  };
}

type CreditNoteRow = InvoiceRow & { invoice_number: string; invoice_date: Date | string; reason: string | null; cancelled_at: Date | string | null };

/** The buyer's copy of a credit note, after the signed link was checked (withService). */
export async function getCreditNoteForBuyer(service: UserTx, token: string): Promise<Omit<CreditNote, "invoiceId" | "refundId"> | null> {
  const id = verifyCreditNoteToken(token);
  if (!id) return null;
  const [r] = await service.execute<CreditNoteRow>(sql`select * from app.get_credit_note(${id})`);
  if (!r) return null;
  return {
    id: r.id,
    number: r.number,
    issuedAt: new Date(r.issued_at),
    seller: r.seller,
    buyer: r.buyer,
    placeOfSupply: r.place_of_supply,
    lines: r.lines,
    currency: r.currency,
    taxable: r.taxable,
    cgst: r.cgst,
    sgst: r.sgst,
    igst: r.igst,
    total: r.total,
    invoiceNumber: r.invoice_number,
    invoiceDate: new Date(r.invoice_date),
    reason: r.reason,
    cancelledAt: r.cancelled_at ? new Date(r.cancelled_at) : null,
  };
}

/** The invoice link token for a paid order or a subscription's latest charge (withService, on the thank-you page). */
export async function invoiceTokenFor(service: UserTx, ref: { orderId?: string; subscriptionId?: string }) {
  const id = ref.orderId ?? ref.subscriptionId;
  if (!id || !/^[0-9a-f-]{36}$/i.test(id)) return null;
  const [r] = ref.orderId
    ? await service.execute<{ id: string | null }>(sql`select app.order_invoice_id(${id}) as id`)
    : await service.execute<{ id: string | null }>(sql`select app.subscription_invoice_id(${id}) as id`);
  return r?.id ? invoiceToken(r.id) : null;
}

function linkKey(purpose: "invoice-link" | "credit-note-link") {
  const raw = process.env.APP_ENCRYPTION_KEY;
  if (!raw) throw new Error("APP_ENCRYPTION_KEY is not set");
  return createHmac("sha256", Buffer.from(raw, "base64")).update(purpose).digest();
}

const signedLink = (purpose: "invoice-link" | "credit-note-link", id: string) => `${id}.${createHmac("sha256", linkKey(purpose)).update(id).digest("base64url").slice(0, 22)}`;

function verifySignedLink(purpose: "invoice-link" | "credit-note-link", token: string): string | null {
  const [id, sig, ...rest] = token.split(".");
  if (!id || !sig || rest.length || !/^[0-9a-f-]{36}$/i.test(id)) return null;
  const expected = signedLink(purpose, id).split(".")[1]!;
  return sig.length === expected.length && timingSafeEqual(Buffer.from(sig), Buffer.from(expected)) ? id : null;
}

/** `<invoice id>.<signature>`: the buyer's link to their invoice (/invoice/<token>). */
export const invoiceToken = (invoiceId: string) => signedLink("invoice-link", invoiceId);
export const verifyInvoiceToken = (token: string) => verifySignedLink("invoice-link", token);

/** `<credit note id>.<signature>`: the buyer's link to their credit note (/credit-note/<token>), signed separately. */
export const creditNoteToken = (creditNoteId: string) => signedLink("credit-note-link", creditNoteId);
export const verifyCreditNoteToken = (token: string) => verifySignedLink("credit-note-link", token);

/** Rupees in words for the invoice ("Rupees One Thousand One Hundred Eighty Only"). */
export function amountInWords(paise: number) {
  const ones = ["", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen", "Sixteen", "Seventeen", "Eighteen", "Nineteen"];
  const tens = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];
  const two = (n: number) => (n < 20 ? ones[n]! : `${tens[Math.floor(n / 10)]}${n % 10 ? ` ${ones[n % 10]}` : ""}`);
  const three = (n: number) => [n >= 100 ? `${ones[Math.floor(n / 100)]} Hundred` : "", n % 100 ? two(n % 100) : ""].filter(Boolean).join(" ");
  const words = (n: number): string => {
    if (n === 0) return "Zero";
    const parts: string[] = [];
    const crore = Math.floor(n / 10_000_000);
    const lakh = Math.floor((n % 10_000_000) / 100_000);
    const thousand = Math.floor((n % 100_000) / 1000);
    const rest = n % 1000;
    if (crore) parts.push(`${words(crore)} Crore`);
    if (lakh) parts.push(`${two(lakh)} Lakh`);
    if (thousand) parts.push(`${two(thousand)} Thousand`);
    if (rest) parts.push(three(rest));
    return parts.join(" ");
  };
  const rupees = Math.floor(paise / 100);
  const p = paise % 100;
  return `Rupees ${words(rupees)}${p ? ` and ${two(p)} Paise` : ""} Only`;
}
