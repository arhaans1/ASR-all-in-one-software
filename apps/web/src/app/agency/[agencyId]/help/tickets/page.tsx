import { getClientSupport, listSupportThreads } from "@asr/core";
import Link from "next/link";
import { setClientSupportAction } from "@/app/support/actions";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { NoTickets, TicketList } from "@/components/support/tickets";
import { Card, PageHeader, SelectField } from "@/components/ui";
import { buttonClass } from "@/components/ui/button";
import { asUser, requireAgency } from "@/lib/session";

export const metadata = { title: "Support tickets" };

/**
 * The agency's support tickets (docs/SUPPORT.md): its own and its client accounts' for people who manage the team,
 * otherwise the person's own. White-label managers choose whether client accounts can contact ASR support.
 */
export default async function AgencyTicketsPage({ params }: { params: Promise<{ agencyId: string }> }) {
  const { agencyId } = await params;
  const access = await requireAgency(agencyId);
  const { threads, clientSupport } = await asUser(async (tx, user) => ({
    threads: await listSupportThreads(tx, user.sub, { agencyId, kind: "customer", limit: 200 }),
    clientSupport: await getClientSupport(tx, agencyId),
  }));
  const base = `/agency/${agencyId}/help/tickets`;
  const canWhiteLabel = access.permissions.includes("white_label.manage");
  return (
    <>
      <nav className="mb-3 text-sm">
        <Link href={`/agency/${agencyId}/help`} className="text-muted hover:underline">
          ← Help
        </Link>
      </nav>
      <PageHeader
        title="Support tickets"
        description="Questions and problems sent to ASR support by your team and your client accounts."
        actions={
          <Link href={`${base}/new`} className={buttonClass("primary")}>
            Contact support
          </Link>
        }
      />
      <div className="space-y-6">
        <TicketList threads={threads} base={base} viewer="customer" showPlace empty={<NoTickets />} />
        {canWhiteLabel ? (
          <Card className="max-w-3xl p-5">
            <h2 className="mb-1 font-medium text-ink">Support for your client accounts</h2>
            <p className="mb-3 text-sm text-muted">
              Choose whether people in your client accounts can contact ASR support themselves. If you support your clients yourself, turn it off: they
              still have the help articles, and your team can raise tickets for them.
            </p>
            <ActionForm action={setClientSupportAction.bind(null, agencyId)} className="flex flex-wrap items-end gap-3">
              <SelectField label="Client accounts can contact" name="client_support" defaultValue={clientSupport}>
                <option value="asr">ASR support</option>
                <option value="off">Nobody (we support our clients)</option>
              </SelectField>
              <SubmitButton variant="secondary">Save</SubmitButton>
            </ActionForm>
          </Card>
        ) : null}
      </div>
    </>
  );
}
