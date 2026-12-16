import { listSupportThreads } from "@asr/core";
import { IntentLink as Link } from "@/components/intent-link";
import { NoTickets, TicketList } from "@/components/support/tickets";
import { PageHeader } from "@/components/ui";
import { buttonClass } from "@/components/ui/button";
import { asUser, requireAgencySection } from "@/lib/session";

export const metadata = { title: "Support tickets" };

/**
 * The agency's tickets to ASR support (docs/SUPPORT.md): about the agency or one of its client accounts; every one for
 * people who manage the team, otherwise the person's own. Client accounts' own tickets go to the agency, in Client tickets.
 */
export default async function AgencyTicketsPage({ params }: { params: Promise<{ agencyId: string }> }) {
  const { agencyId } = await params;
  await requireAgencySection(agencyId, "help");
  const threads = await asUser((tx, user) => listSupportThreads(tx, user.sub, { agencyId, desk: "asr", kind: "customer", limit: 200 }));
  const base = `/agency/${agencyId}/help/tickets`;
  return (
    <>
      <nav className="mb-3 text-sm">
        <Link href={`/agency/${agencyId}/help`} className="text-muted hover:underline">
          ← Help
        </Link>
      </nav>
      <PageHeader
        title="Support tickets"
        description="Questions and problems your team sent to ASR support."
        actions={
          <div className="flex flex-wrap gap-2">
            <Link href={`/agency/${agencyId}/help/clients`} className={buttonClass("secondary")}>
              Client tickets
            </Link>
            <Link href={`${base}/new`} className={buttonClass("primary")}>
              Contact ASR support
            </Link>
          </div>
        }
      />
      <TicketList threads={threads} base={base} viewer="customer" showPlace empty={<NoTickets />} />
    </>
  );
}
