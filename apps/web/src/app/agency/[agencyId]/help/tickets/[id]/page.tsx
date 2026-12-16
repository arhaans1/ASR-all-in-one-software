import { getSupportThread, markSupportRead } from "@asr/core";
import { notFound, redirect } from "next/navigation";
import { CustomerTicket } from "@/components/support/customer-ticket";
import { asUser, requireAgencySection } from "@/lib/session";

export const metadata = { title: "Support ticket" };

export default async function AgencyTicketPage({ params }: { params: Promise<{ agencyId: string; id: string }> }) {
  const { agencyId, id } = await params;
  await requireAgencySection(agencyId, "help");
  const found = await asUser(async (tx) => {
    const t = await getSupportThread(tx, id);
    if (t && t.thread.agencyId === agencyId) await markSupportRead(tx, id);
    return t;
  });
  if (!found || found.thread.agencyId !== agencyId) notFound();
  // A client's ticket to the agency: the agency answers it from Client tickets.
  if (found.thread.desk === "agency") redirect(`/agency/${agencyId}/help/clients/${id}`);
  return <CustomerTicket {...found} base={`/agency/${agencyId}/help/tickets`} />;
}
