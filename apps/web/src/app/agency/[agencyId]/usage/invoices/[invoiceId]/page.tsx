import { getAgencyInvoice } from "@asr/core";
import { IntentLink as Link } from "@/components/intent-link";
import { notFound } from "next/navigation";
import { InvoiceView } from "@/components/invoice/invoice-view";
import { asUser, requireAgencySection } from "@/lib/session";

export const metadata = { title: "Invoice" };

/** ASR's GST invoice for one plan payment (agency owners). */
export default async function AgencyInvoicePage({ params }: { params: Promise<{ agencyId: string; invoiceId: string }> }) {
  const { agencyId, invoiceId } = await params;
  const access = await requireAgencySection(agencyId, "usage");
  if (access.role !== "owner" && access.role !== "platform_admin") notFound();
  const invoice = await asUser((tx) => getAgencyInvoice(tx, invoiceId, agencyId));
  if (!invoice) notFound();
  return (
    <div>
      <Link href={`/agency/${agencyId}/usage`} className="mb-4 inline-block text-sm text-muted hover:underline print:hidden">← Plan & usage</Link>
      <div className="overflow-hidden rounded-2xl ring-1 ring-black/5">
        <InvoiceView invoice={invoice} />
      </div>
    </div>
  );
}
