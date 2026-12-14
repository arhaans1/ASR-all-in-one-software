import { getCreditNote } from "@asr/core";
import { IntentLink as Link } from "@/components/intent-link";
import { notFound } from "next/navigation";
import { InvoiceView } from "@/components/invoice/invoice-view";
import { asUser, requireModule } from "@/lib/session";

export const metadata = { title: "Credit note" };

export default async function CreditNotePage({ params }: { params: Promise<{ subAccountId: string; creditNoteId: string }> }) {
  const { subAccountId, creditNoteId } = await params;
  await requireModule(subAccountId, "payments");
  const note = await asUser((tx) => getCreditNote(tx, subAccountId, creditNoteId));
  if (!note) notFound();
  return (
    <div>
      <div className="mb-4 flex gap-4 text-sm print:hidden">
        <Link href={`/s/${subAccountId}/payments`} className="text-muted hover:underline">← Payments</Link>
        <Link href={`/s/${subAccountId}/payments/invoices/${note.invoiceId}`} className="text-brand hover:underline">Invoice {note.invoiceNumber}</Link>
      </div>
      <div className="overflow-hidden rounded-2xl ring-1 ring-black/5">
        <InvoiceView invoice={note} note={note} />
      </div>
    </div>
  );
}
