import { supportCanOpen } from "@asr/core";
import { IntentLink as Link } from "@/components/intent-link";
import { openTicketAction } from "@/app/support/actions";
import { NewTicketForm } from "@/components/support/tickets";
import { Card, EmptyState, PageHeader } from "@/components/ui";
import { asUser, requireSubAccount } from "@/lib/session";

export const metadata = { title: "Contact support" };

export default async function NewSubAccountTicketPage({ params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  const ctx = await requireSubAccount(subAccountId);
  const canOpen = await asUser((tx) => supportCanOpen(tx, ctx.agency.id, subAccountId));
  const base = `/s/${subAccountId}/help/tickets`;
  return (
    <>
      <nav className="mb-3 text-sm">
        <Link href={base} className="text-muted hover:underline">
          ← Support tickets
        </Link>
      </nav>
      <PageHeader title="Contact support" description="Tell us what's wrong. We reply here and by email, and you can answer either way." />
      {canOpen ? (
        <Card className="max-w-3xl p-5">
          <NewTicketForm action={openTicketAction.bind(null, base, ctx.agency.id, subAccountId)} />
        </Card>
      ) : (
        <EmptyState title="Support comes from your agency">Your agency looks after support for this account. Contact them directly.</EmptyState>
      )}
    </>
  );
}
