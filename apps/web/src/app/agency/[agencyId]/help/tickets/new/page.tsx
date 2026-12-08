import { listSubAccounts } from "@asr/core";
import Link from "next/link";
import { openTicketAction } from "@/app/support/actions";
import { NewTicketForm } from "@/components/support/tickets";
import { Card, PageHeader } from "@/components/ui";
import { asUser, requireAgency } from "@/lib/session";

export const metadata = { title: "Contact support" };

export default async function NewAgencyTicketPage({ params }: { params: Promise<{ agencyId: string }> }) {
  const { agencyId } = await params;
  await requireAgency(agencyId);
  const accounts = await asUser((tx) => listSubAccounts(tx, agencyId));
  const base = `/agency/${agencyId}/help/tickets`;
  return (
    <>
      <nav className="mb-3 text-sm">
        <Link href={base} className="text-muted hover:underline">
          ← Support tickets
        </Link>
      </nav>
      <PageHeader title="Contact support" description="Tell us what's wrong. We reply here and by email, and you can answer either way." />
      <Card className="max-w-3xl p-5">
        <NewTicketForm action={openTicketAction.bind(null, base, agencyId, null)} accounts={accounts.map((a) => ({ id: a.id, name: a.name }))} />
      </Card>
    </>
  );
}
