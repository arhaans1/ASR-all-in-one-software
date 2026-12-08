import { getSupportThread, markSupportRead } from "@asr/core";
import { notFound } from "next/navigation";
import { CustomerTicket } from "@/components/support/customer-ticket";
import { asUser, requireAgency } from "@/lib/session";

export const metadata = { title: "Support ticket" };

export default async function AgencyTicketPage({ params }: { params: Promise<{ agencyId: string; id: string }> }) {
  const { agencyId, id } = await params;
  await requireAgency(agencyId);
  const found = await asUser(async (tx) => {
    const t = await getSupportThread(tx, id);
    if (t && t.thread.agencyId === agencyId) await markSupportRead(tx, id);
    return t;
  });
  if (!found || found.thread.agencyId !== agencyId) notFound();
  return <CustomerTicket {...found} base={`/agency/${agencyId}/help/tickets`} />;
}
