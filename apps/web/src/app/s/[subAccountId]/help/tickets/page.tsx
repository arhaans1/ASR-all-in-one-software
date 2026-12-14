import { listSupportThreads, supportCanOpen } from "@asr/core";
import { IntentLink as Link } from "@/components/intent-link";
import { NoTickets, TicketList } from "@/components/support/tickets";
import { PageHeader } from "@/components/ui";
import { buttonClass } from "@/components/ui/button";
import { asUser, requireSubAccount } from "@/lib/session";

export const metadata = { title: "Support tickets" };

/** This client account's support tickets (docs/SUPPORT.md): the person's own, or all of them for the account's admins. */
export default async function SubAccountTicketsPage({ params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  const ctx = await requireSubAccount(subAccountId);
  const { threads, canOpen } = await asUser(async (tx, user) => ({
    threads: await listSupportThreads(tx, user.sub, { subAccountId, kind: "customer", limit: 200 }),
    canOpen: await supportCanOpen(tx, ctx.agency.id, subAccountId),
  }));
  const base = `/s/${subAccountId}/help/tickets`;
  return (
    <>
      <nav className="mb-3 text-sm">
        <Link href={`/s/${subAccountId}/help`} className="text-muted hover:underline">
          ← Help
        </Link>
      </nav>
      <PageHeader
        title="Support tickets"
        description="Questions and problems you've sent to support, and their answers."
        actions={canOpen ? <Link href={`${base}/new`} className={buttonClass("primary")}>Contact support</Link> : null}
      />
      <TicketList threads={threads} base={base} viewer="customer" showPlace={false} empty={<NoTickets>{canOpen ? undefined : "Your agency looks after support for this account. Contact them directly."}</NoTickets>} />
    </>
  );
}
