import type { UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { GST_RATES } from "./document-math";
import { createDocument, getDocument, publishDocument } from "./documents";
import { UserFacingError } from "./errors";
import { formatMoney, listPaymentAccounts } from "./payments";

/**
 * "Request payment" (docs/CONVERSATIONS.md "Request a payment"): GoHighLevel's Text2Pay. A one-line invoice for any
 * amount, made for the conversation's contact and marked sent, whose link goes into the reply. With a payment gateway
 * connected the client pays it online (the invoice's payment link); without one it shows the bank details.
 */
export const paymentRequestInput = z.object({
  description: z.string().trim().min(1, "Say what the payment is for").max(200, "Keep it under 200 characters"),
  /** In rupees (or the main unit), before GST. */
  amount: z.coerce
    .number({ message: "Enter an amount" })
    .min(1, "The amount must be at least 1")
    .max(10_000_000, "That amount is too large")
    .refine((v) => Math.abs(v * 100 - Math.round(v * 100)) < 1e-6, "Use at most 2 decimal places"),
  gstRate: z.coerce
    .number()
    .int()
    .refine((v) => (GST_RATES as readonly number[]).includes(v), "Pick a GST rate")
    .default(0),
});
export type PaymentRequestInput = z.input<typeof paymentRequestInput>;

export type PaymentRequest = {
  documentId: string;
  number: string;
  /** In paise, GST included. */
  total: number;
  currency: string;
  /** The client's link to view (and, with a gateway, pay) the invoice. */
  link: string;
  /** True when the client can pay it online. */
  online: boolean;
  /** A ready reply: "Here is your payment link for Coaching call (₹2,000.00): <link>". */
  message: string;
};

/** True when the person can make invoices (Payments open and "Manage payments"), so the inbox shows "Request payment". */
export async function canRequestPayment(tx: UserTx, subAccountId: string): Promise<boolean> {
  const [row] = await tx.execute<{ ok: boolean | null }>(
    sql`select app.has_module(${subAccountId}::uuid, 'payments') and app.can(${subAccountId}::uuid, 'payments.manage') as ok`,
  );
  return row?.ok === true;
}

/** Makes the invoice for the contact (as the person, so row-level security applies), marks it sent and returns its link. */
export async function createPaymentRequest(
  tx: UserTx,
  scope: { agencyId: string; subAccountId: string; userId: string },
  contactId: string,
  input: PaymentRequestInput,
  origin: string,
): Promise<PaymentRequest> {
  const data = paymentRequestInput.parse(input);
  if (!z.uuid().safeParse(contactId).success) throw new UserFacingError("Contact not found.");
  const online = (await listPaymentAccounts(tx, scope.subAccountId)).length > 0;
  const id = await createDocument(tx, scope, {
    kind: "invoice",
    contactId,
    title: data.description,
    gstMode: data.gstRate ? "gst" : "non_gst",
    lines: [{ name: data.description, qty: 1, unitPrice: Math.round(data.amount * 100), rate: data.gstRate }],
    paymentLink: online,
  });
  const link = await publishDocument(tx, scope.subAccountId, id, origin);
  const doc = await getDocument(tx, scope.subAccountId, id);
  if (!doc) throw new UserFacingError("The invoice couldn't be made. Try again.");
  const amount = formatMoney(doc.total, doc.currency);
  const message = online
    ? `Here is your payment link for ${data.description} (${amount}): ${link}`
    : `Here is the invoice for ${data.description} (${amount}). The payment details are on it: ${link}`;
  return { documentId: id, number: doc.number, total: doc.total, currency: doc.currency, link, online, message };
}
