import { DELIVERY_STARTERS, getAgencyDelivery } from "@asr/core";
import { notFound } from "next/navigation";
import { Card, CardBody, CardHeader, PageHeader } from "@/components/ui";
import { asUser, requireAgency } from "@/lib/session";
import { LibraryTemplateEditor, StartDelivery } from "./editor";

export const metadata = { title: "Client delivery" };

/**
 * Client delivery (docs/ONBOARDING-REVAMP.md §9): how this agency delivers to its managed client accounts. Starts from
 * a built-in starter (a copy the agency then owns) or blank. This part: the Library folder template.
 */
export default async function ClientDeliveryPage({ params }: { params: Promise<{ agencyId: string }> }) {
  const { agencyId } = await params;
  const ctx = await requireAgency(agencyId);
  if (!ctx.permissions.includes("client_delivery.manage")) notFound();
  const delivery = await asUser((tx) => getAgencyDelivery(tx, agencyId));
  return (
    <>
      <PageHeader title="Client delivery" description="Your process for client accounts you manage: the folders every new client gets in their Library. Self-managed accounts don't use any of this." />
      {!delivery.exists ? (
        <StartDelivery agencyId={agencyId} starters={Object.entries(DELIVERY_STARTERS).map(([key, label]) => ({ key, label }))} />
      ) : (
        <Card>
          <CardHeader
            title="Library folders"
            description={`The top tabs and the folders inside them that every new managed client gets.${delivery.starter ? ` Started from "${DELIVERY_STARTERS[delivery.starter]}".` : ""} Fixed folders can't be deleted by clients; you can rename or hide them per account.`}
          />
          <CardBody>
            <LibraryTemplateEditor agencyId={agencyId} initial={delivery.libraryFolders} />
          </CardBody>
        </Card>
      )}
    </>
  );
}
