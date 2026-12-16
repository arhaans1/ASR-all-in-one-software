import { getProspectAudit } from "@asr/core";
import { IntentLink as Link } from "@/components/intent-link";
import { notFound } from "next/navigation";
import { ProspectReport } from "@/components/prospecting/prospect-report";
import { PageHeader } from "@/components/ui";
import { buttonClass } from "@/components/ui/button";
import { asUser, requireAgencySection } from "@/lib/session";

export const metadata = { title: "Website audit" };

/** One audit inside the app, with a link to the printable copy for the prospect. */
export default async function ProspectAuditPage({ params }: { params: Promise<{ agencyId: string; auditId: string }> }) {
  const { agencyId, auditId } = await params;
  const ctx = await requireAgencySection(agencyId, "prospecting");
  const audit = await asUser((tx) => getProspectAudit(tx, auditId));
  if (!audit || audit.agencyId !== agencyId) notFound();
  return (
    <>
      <PageHeader
        title={audit.businessName}
        description="Website audit"
        eyebrow={<Link href={`/agency/${agencyId}/prospecting`} className="hover:text-ink">← Prospecting</Link>}
        actions={<a href={`/prospect/${audit.id}`} target="_blank" rel="noreferrer" className={buttonClass("secondary")}>Printable report</a>}
      />
      <div className="max-w-4xl">
        <ProspectReport audit={audit} agencyName={ctx.agency.name} />
      </div>
    </>
  );
}
