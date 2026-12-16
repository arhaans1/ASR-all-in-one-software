import { FUNNEL_KINDS, getAgencyFunnelType } from "@asr/core";
import { IntentLink as Link } from "@/components/intent-link";
import { notFound } from "next/navigation";
import { PageHeader } from "@/components/ui";
import { asUser, requireAgencySection } from "@/lib/session";
import { FunnelTypeEditor } from "./editor";

export const metadata = { title: "Funnel type" };

/** One funnel type's details and task template (Client delivery, docs/ONBOARDING-REVAMP.md §9). */
export default async function FunnelTypePage({ params }: { params: Promise<{ agencyId: string; key: string }> }) {
  const { agencyId, key } = await params;
  const ctx = await requireAgencySection(agencyId, "client_delivery");
  if (!ctx.permissions.includes("client_delivery.manage")) notFound();
  const type = await asUser((tx) => getAgencyFunnelType(tx, agencyId, key, { includeArchived: true }));
  if (!type) notFound();
  return (
    <div className="max-w-4xl space-y-4">
      <Link href={`/agency/${agencyId}/client-delivery`} className="text-sm text-muted hover:text-ink">
        ← Client delivery
      </Link>
      <PageHeader title={type.name} description={`The tasks a "${type.projectName}" project gets when it's launched.${type.archived ? " Archived: new accounts can't pick it." : ""}`} />
      <FunnelTypeEditor key={type.key} agencyId={agencyId} type={type} builderTypes={Object.entries(FUNNEL_KINDS).map(([k, v]) => ({ key: k, label: v.label }))} />
    </div>
  );
}
