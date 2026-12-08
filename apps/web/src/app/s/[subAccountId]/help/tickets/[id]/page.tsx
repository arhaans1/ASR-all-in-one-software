import { getSupportThread, markSupportRead } from "@asr/core";
import { notFound } from "next/navigation";
import { CustomerTicket } from "@/components/support/customer-ticket";
import { asUser, requireSubAccount } from "@/lib/session";

export const metadata = { title: "Support ticket" };

export default async function SubAccountTicketPage({ params }: { params: Promise<{ subAccountId: string; id: string }> }) {
  const { subAccountId, id } = await params;
  await requireSubAccount(subAccountId);
  const found = await asUser(async (tx) => {
    const t = await getSupportThread(tx, id);
    if (t && t.thread.subAccountId === subAccountId) await markSupportRead(tx, id);
    return t;
  });
  if (!found || found.thread.subAccountId !== subAccountId) notFound();
  return <CustomerTicket {...found} base={`/s/${subAccountId}/help/tickets`} />;
}
