import type { UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { clientOriginsForRun } from "./client-origin";
import { deliverMessage } from "./conversations";
import { creditNoteToken, invoiceToken } from "./gst";
import { formatMoney } from "./payments";
import type { EmailPresentation } from "./email-layout";
import { appOrigin } from "./trigger-links";

/**
 * Buyers get their GST invoice by email when it's issued, and their credit note when a refund is
 * (docs/PAYMENTS.md "Invoice and credit note emails"). Sent from the account's own email, like form confirmations,
 * and saved in the contact's conversation. Business profile → "Email buyers their invoices" turns it off.
 */

export type DueInvoiceEmail = {
  kind: "invoice" | "credit_note";
  id: string;
  sub_account_id: string;
  contact_id: string;
  email: string;
  first_name: string | null;
  number: string;
  total: number;
  currency: string;
  business: string;
  invoice_number: string | null;
};

export const invoiceLink = (origin: string, invoiceId: string) => `${origin.replace(/\/+$/, "")}/invoice/${invoiceToken(invoiceId)}`;
export const creditNoteLink = (origin: string, creditNoteId: string) => `${origin.replace(/\/+$/, "")}/credit-note/${creditNoteToken(creditNoteId)}`;

const issuedOn = () => new Date().toLocaleDateString("en-IN", { day: "numeric", month: "long", year: "numeric", timeZone: "Asia/Kolkata" });

/** The email's subject, plain-text body, and the structured card (details are not repeated in the prose). */
export function invoiceEmail(d: Pick<DueInvoiceEmail, "kind" | "first_name" | "number" | "total" | "currency" | "business" | "invoice_number">, link: string) {
  const hi = `Hi ${d.first_name?.trim() || "there"},`;
  const amount = formatMoney(d.total, d.currency);
  const name = d.first_name?.trim() || "there";
  if (d.kind === "credit_note") {
    return {
      subject: `Credit note ${d.number} from ${d.business}`.slice(0, 200),
      body: `${hi}\n\nYour refund of ${amount} has been processed. Here is your credit note ${d.number}${d.invoice_number ? ` against invoice ${d.invoice_number}` : ""}:\n${link}\n\nYou can print it or save it as a PDF from that page.\n\n${d.business}`,
      presentation: {
        intro: `Hi ${name},\n\nYour refund of ${amount} has been processed.`,
        details: [
          { label: "Credit note", value: d.number },
          ...(d.invoice_number ? [{ label: "Invoice no.", value: d.invoice_number }] : []),
          { label: "Amount refunded", value: amount, emphasize: true },
          { label: "Date", value: issuedOn() },
        ],
        button: { label: "View credit note", url: link },
        signoff: "Thanks,",
      } satisfies EmailPresentation,
    };
  }
  return {
    subject: `Invoice ${d.number} from ${d.business}`.slice(0, 200),
    body: `${hi}\n\nThank you for your payment of ${amount}. Here is your tax invoice ${d.number}:\n${link}\n\nYou can print it or save it as a PDF from that page.\n\n${d.business}`,
    presentation: {
      intro: `Hi ${name},\n\nThank you for your payment.`,
      details: [
        { label: "Invoice no.", value: d.number },
        { label: "Amount paid", value: amount, emphasize: true },
        { label: "Date", value: issuedOn() },
      ],
      button: { label: "View invoice", url: link },
      signoff: "Thanks,",
    } satisfies EmailPresentation,
  };
}

/** The tick: emails invoices and credit notes that are due. Each is sent once; a failed send isn't retried. */
export async function runInvoiceEmails(
  run: <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>,
  opts: { limit?: number; deps?: Parameters<typeof deliverMessage>[2]; origin?: string | null } = {},
) {
  const appAddress = opts.origin ?? appOrigin();
  if (!appAddress) return { due: 0, sent: 0 };
  // Each account's links open on its own working domain, else the app's address.
  const originsFor = clientOriginsForRun(run, appAddress);
  const due = await run((tx) => tx.execute<DueInvoiceEmail>(sql`select * from app.invoice_emails_due(${opts.limit ?? 25}::int)`));
  let sent = 0;
  for (const d of due) {
    try {
      const origin = (await originsFor(d.sub_account_id)).links ?? appAddress;
      const email = invoiceEmail(d, d.kind === "credit_note" ? creditNoteLink(origin, d.id) : invoiceLink(origin, d.id));
      const status = await run(async (tx) => {
        const [marked] = await tx.execute<{ ok: boolean }>(sql`select app.invoice_mark_emailed(${d.kind}, ${d.id}::uuid) as ok`);
        if (!marked?.ok) return "skipped" as const;
        const [row] = await tx.execute<{ id: string | null }>(sql`select app.queue_system_email(${d.sub_account_id}::uuid, ${d.contact_id}::uuid, ${email.subject}, ${email.body}) as id`);
        if (!row?.id) return "failed" as const;
        return deliverMessage(tx, { messageId: row.id, subAccountId: d.sub_account_id, channel: "email", to: d.email, subject: email.subject, body: email.body, presentation: email.presentation }, opts.deps);
      });
      if (status === "sent") sent++;
    } catch (error) {
      console.error("invoice email failed", d.kind, d.id, error);
    }
  }
  return { due: due.length, sent };
}
