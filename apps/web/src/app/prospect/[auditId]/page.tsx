import { getProspectAudit } from "@asr/core";
import { notFound } from "next/navigation";
import { PrintButton } from "@/components/invoice/print-button";
import { ProspectReport } from "@/components/prospecting/prospect-report";
import { asUser, requireAgency } from "@/lib/session";

export const metadata = { title: "Website audit" };

/**
 * The printable audit (docs/PROSPECTING.md): the agency's team prints it or saves it as a PDF to send the prospect.
 * Signed-in agency members only (row-level security); there is no public link.
 */
export default async function PrintableProspectAudit({ params }: { params: Promise<{ auditId: string }> }) {
  const { auditId } = await params;
  const audit = await asUser((tx) => getProspectAudit(tx, auditId));
  if (!audit) notFound();
  const ctx = await requireAgency(audit.agencyId);
  return (
    <main className="min-h-screen bg-gray-50 px-4 py-8 print:bg-white print:p-0">
      <div className="mx-auto max-w-3xl">
        <div className="mb-4 flex justify-end print:hidden">
          <PrintButton />
        </div>
        <ProspectReport audit={audit} agencyName={ctx.agency.name} />
      </div>
    </main>
  );
}
