import { getInvoiceForBuyer } from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import { notFound } from "next/navigation";
import { InvoiceView } from "@/components/invoice/invoice-view";

export const dynamic = "force-dynamic";
export const metadata = { title: { absolute: "Invoice" }, robots: { index: false } };

/** The buyer's copy of their GST invoice. The link is signed (see invoiceToken), so no login. */
export default async function BuyerInvoicePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const invoice = await withService(getDatabase(), (tx) => getInvoiceForBuyer(tx, decodeURIComponent(token)));
  if (!invoice) notFound();
  return (
    <main data-light-page="" className="min-h-screen bg-[#f6f6f8] px-4 py-8 print:bg-white print:p-0">
      <div className="mx-auto max-w-3xl overflow-hidden rounded-2xl shadow-sm ring-1 ring-black/5 print:shadow-none print:ring-0">
        <InvoiceView invoice={invoice} />
      </div>
    </main>
  );
}
