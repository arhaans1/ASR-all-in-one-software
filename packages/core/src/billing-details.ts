import { companies, contacts, subAccounts, type UserTx } from "@asr/db";
import { and, eq, sql } from "drizzle-orm";
import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { clientPublicOrigin } from "./client-origin";
import { contactDisplayName } from "./contacts";
import { openConversation, queueMessage, type QueuedMessage } from "./conversations";
import { isPermissionDenied, UserFacingError } from "./errors";
import { GST_STATES } from "./gst-states";
import { isValidGstin } from "./gst";

/**
 * Client billing details (docs/PAYMENTS.md "Client billing details"). The team sends a contact a signed link to a hosted
 * form (/billing-details/<token>); what they fill in lands on their company (added when the account has none of that
 * name) and the contact is linked to it. Proposals, estimates, contracts and invoices prefill the client from it.
 */

export const BILLING_LINK_DAYS = 30;
export const BILLING_CHANNELS = ["email", "whatsapp", "whatsapp_qr"] as const;
export type BillingChannel = (typeof BILLING_CHANNELS)[number];

function linkKey() {
  const raw = process.env.APP_ENCRYPTION_KEY;
  if (!raw) throw new Error("APP_ENCRYPTION_KEY is not set");
  return createHmac("sha256", Buffer.from(raw, "base64")).update("billing-details-link").digest();
}

const sign = (body: string) => createHmac("sha256", linkKey()).update(body).digest("base64url").slice(0, 32);

/** `<contact id>.<expiry, base 36 seconds>.<signature>`: the contact's link to the billing details form. */
export function billingDetailsToken(contactId: string, now = Date.now()) {
  const body = `${contactId}.${Math.floor(now / 1000 + BILLING_LINK_DAYS * 86_400).toString(36)}`;
  return `${body}.${sign(body)}`;
}

/** The contact a billing details link is for, while it's unexpired and the signature checks out. */
export function verifyBillingDetailsToken(token: string, now = Date.now()): string | null {
  const [id, exp, sig, ...rest] = token.split(".");
  if (!id || !exp || !sig || rest.length || !/^[0-9a-f-]{36}$/i.test(id) || !/^[0-9a-z]{1,10}$/.test(exp)) return null;
  if (parseInt(exp, 36) * 1000 < now) return null;
  const expected = sign(`${id}.${exp}`);
  return sig.length === expected.length && timingSafeEqual(Buffer.from(sig), Buffer.from(expected)) ? id : null;
}

export const billingDetailsPath = (token: string) => `/billing-details/${token}`;

const text = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((v) => v || null);

export const billingDetailsInput = z
  .object({
    companyName: z.string().trim().min(1, "Enter your company or billing name").max(200),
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
    address: z.string().trim().min(1, "Enter your billing address").max(500),
    stateCode: text(2),
    email: text(200).refine((v) => !v || z.email().safeParse(v).success, "Enter a valid email"),
    phone: text(40).refine((v) => !v || v.replace(/\D/g, "").length >= 7, "Enter a valid phone number"),
  })
  .transform((d) => ({ ...d, stateCode: d.gstin ? d.gstin.slice(0, 2) : d.stateCode }))
  .superRefine((d, ctx) => {
    if (!d.stateCode || !GST_STATES[d.stateCode]) ctx.addIssue({ code: "custom", path: ["stateCode"], message: "Choose your state" });
  });
export type BillingDetailsInput = z.input<typeof billingDetailsInput>;

export type BillingDetailsForm = {
  business: string;
  name: string;
  companyName: string;
  gstin: string;
  pan: string;
  address: string;
  stateCode: string;
  email: string;
  phone: string;
};

type FormRow = {
  business: string;
  first_name: string | null;
  last_name: string | null;
  email: string | null;
  phone: string | null;
  company_name: string | null;
  gstin: string | null;
  pan: string | null;
  address: string | null;
  state_code: string | null;
  billing_email: string | null;
  billing_phone: string | null;
};

/** The hosted form's starting values (withService, after the link's signature is checked). Null: bad or expired link. */
export async function getBillingDetailsForm(service: UserTx, token: string): Promise<BillingDetailsForm | null> {
  const contactId = verifyBillingDetailsToken(token);
  if (!contactId) return null;
  const [r] = await service.execute<FormRow>(sql`select * from app.billing_details_form(${contactId})`);
  if (!r) return null;
  return {
    business: r.business,
    name: [r.first_name, r.last_name].filter(Boolean).join(" "),
    companyName: r.company_name ?? "",
    gstin: r.gstin ?? "",
    pan: r.pan ?? "",
    address: r.address ?? "",
    stateCode: r.state_code ?? "",
    email: r.billing_email ?? r.email ?? "",
    phone: r.billing_phone ?? r.phone ?? "",
  };
}

/** Saves what the contact filled in (withService). Returns false for a bad or expired link. */
export async function submitBillingDetails(service: UserTx, token: string, input: BillingDetailsInput): Promise<boolean> {
  const contactId = verifyBillingDetailsToken(token);
  if (!contactId) return false;
  const data = billingDetailsInput.parse(input);
  const [r] = await service.execute<{ id: string | null }>(sql`select app.billing_details_submit(${contactId}, ${JSON.stringify(data)}::jsonb) as id`);
  return Boolean(r?.id);
}

export const DEFAULT_BILLING_MESSAGE =
  "Hi {{first_name}}, please share your billing details (company name, GSTIN and billing address) for your invoices from {{business}}: {{link}}";

/**
 * "Request billing details" on a contact: sends the link through the chosen channel (it lands in their conversation
 * like any message). Returns the link, and the queued message for the caller to deliver after the transaction.
 */
export async function requestBillingDetails(
  tx: UserTx,
  scope: { agencyId: string; subAccountId: string; userId: string },
  input: { contactId: string; channel: BillingChannel; origin: string; message?: string | null },
): Promise<{ link: string; queued: QueuedMessage }> {
  const channel = z.enum(BILLING_CHANNELS).parse(input.channel);
  const [contact] = await tx
    .select({ id: contacts.id, firstName: contacts.firstName })
    .from(contacts)
    .where(and(eq(contacts.subAccountId, scope.subAccountId), eq(contacts.id, input.contactId)));
  if (!contact) throw new UserFacingError("Contact not found.");
  const [account] = await tx.select({ name: subAccounts.name }).from(subAccounts).where(eq(subAccounts.id, scope.subAccountId));
  const link = billingDetailsLink(await clientPublicOrigin(tx, scope.subAccountId, input.origin), contact.id);
  const template = input.message?.trim() || DEFAULT_BILLING_MESSAGE;
  if (template.length > 2000) throw new UserFacingError("Keep the message under 2,000 characters.");
  const filled = template
    .replaceAll("{{first_name}}", contact.firstName?.trim() || "there")
    .replaceAll("{{business}}", account?.name ?? "us");
  const body = filled.includes("{{link}}") ? filled.replaceAll("{{link}}", link) : `${filled}\n\n${link}`;
  try {
    const conversationId = await openConversation(tx, scope, contact.id);
    const queued = await queueMessage(tx, scope, conversationId, { channel, subject: channel === "email" ? `Your billing details for ${account?.name ?? "us"}` : undefined, body });
    if (!queued) throw new UserFacingError("The message couldn't be sent. Copy the link instead.");
    return { link, queued };
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("Sending the request needs access to Conversations. Copy the link instead.");
    throw error;
  }
}

/** The contact's billing details form link (for "Copy link"). */
export const billingDetailsLink = (origin: string, contactId: string) => `${origin.replace(/\/+$/, "")}${billingDetailsPath(billingDetailsToken(contactId))}`;

export type ContactBilling = {
  contactId: string;
  name: string;
  email: string | null;
  phone: string | null;
  companyId: string | null;
  companyName: string | null;
  gstin: string | null;
  pan: string | null;
  address: string | null;
  stateCode: string | null;
};

/** A contact's billing details, for prefilling documents: their own name, email and phone, and their company's details. */
export async function contactBilling(tx: UserTx, subAccountId: string, contactId: string): Promise<ContactBilling | null> {
  if (!/^[0-9a-f-]{36}$/i.test(contactId)) return null;
  const [r] = await tx
    .select({
      id: contacts.id,
      firstName: contacts.firstName,
      lastName: contacts.lastName,
      email: contacts.email,
      phone: contacts.phone,
      companyName: contacts.companyName,
      companyId: companies.id,
      company: companies.name,
      companyEmail: companies.email,
      companyPhone: companies.phone,
      gstin: companies.gstin,
      pan: companies.pan,
      address: companies.address,
      stateCode: companies.stateCode,
    })
    .from(contacts)
    .leftJoin(companies, eq(companies.id, contacts.companyId))
    .where(and(eq(contacts.subAccountId, subAccountId), eq(contacts.id, contactId)));
  if (!r) return null;
  return {
    contactId: r.id,
    name: contactDisplayName(r),
    email: r.companyEmail ?? r.email,
    phone: r.companyPhone ?? r.phone,
    companyId: r.companyId,
    companyName: r.company ?? r.companyName,
    gstin: r.gstin,
    pan: r.pan,
    address: r.address,
    stateCode: r.stateCode ?? (r.gstin ? r.gstin.slice(0, 2) : null),
  };
}
