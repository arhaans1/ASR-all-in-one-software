import { getInvoice } from "@asr/core";
import { IntentLink as Link } from "@/components/intent-link";
import { notFound } from "next/navigation";
import { InvoiceView } from "@/components/invoice/invoice-view";
import { asUser, requireModule } from "@/lib/session";

export const metadata = { title: "Invoice" };

export default async function InvoicePage({ params }: { params: Promise<{ subAccountId: string; invoiceId: string }> }) {
  const { subAccountId, invoiceId } = await params;
  await requireModule(subAccountId, "payments");
  const invoice = await asUser((tx) => getInvoice(tx, subAccountId, invoiceId));
  if (!invoice) notFound();
  return (
    <div>
      <Link href={`/s/${subAccountId}/payments`} className="mb-4 inline-block text-sm text-muted hover:underline print:hidden">← Payments</Link>
      <div className="overflow-hidden rounded-2xl ring-1 ring-black/5">
        <InvoiceView invoice={invoice} />
      </div>
    </div>
  );
}
