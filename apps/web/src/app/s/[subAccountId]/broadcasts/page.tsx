import { canManage, listBroadcasts } from "@asr/core";
import { Megaphone } from "lucide-react";
import { RowLink } from "@/components/row-link";
import { FormDialog } from "@/components/form-dialog";
import { Badge, ButtonLink, EmptyState, Field, PageHeader, table } from "@/components/ui";
import { asUser, requireModule, startLoading } from "@/lib/session";
import { zoneTime } from "@/lib/zone-time";
import { createBroadcastAction } from "./actions";
import { STATUS } from "./status";

export const metadata = { title: "Broadcasts" };

export default async function BroadcastsPage({ params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  // Started while the access check runs (RLS applies).
  const load = startLoading(asUser((tx) => listBroadcasts(tx, subAccountId)));
  const ctx = await requireModule(subAccountId, "conversations");
  const list = await load();
  const create = canManage(ctx.level) ? (
    <FormDialog trigger="New broadcast" title="New broadcast" description="An email to all your contacts or to contacts with certain tags." action={createBroadcastAction.bind(null, subAccountId)} submitLabel="Create">
      <Field label="Name (only you see this)" name="name" required autoFocus placeholder="e.g. Diwali offer" />
    </FormDialog>
  ) : null;
  return (
    <>
      <PageHeader
        title="Broadcasts"
        description="Email campaigns sent from your own email account, with an unsubscribe link in every email."
        actions={
          <>
            <ButtonLink variant="secondary" href={`/s/${subAccountId}/broadcasts/templates`}>Email templates</ButtonLink>
            {create}
          </>
        }
      />
      {list.length === 0 ? (
        <EmptyState icon={Megaphone} title="No broadcasts yet" action={create}>Send an offer, a newsletter or an announcement to your contacts.</EmptyState>
      ) : (
        <div className={table.wrap}>
          <table className={table.table}>
            <thead className={table.head}>
              <tr>
                <th className={table.th}>Broadcast</th>
                <th className={table.th}>Status</th>
                <th className={table.th}>Recipients</th>
                <th className={table.th}>Sent</th>
                <th className={table.th}>When</th>
              </tr>
            </thead>
            <tbody>
              {list.map((b) => {
                const [tone, label] = STATUS[b.status as "draft"] ?? STATUS.draft;
                const when = b.status === "scheduled" ? b.scheduledAt : (b.startedAt ?? b.createdAt);
                return (
                  <tr data-click-row="" key={b.id} className={table.row}>
                    <td className={table.td}><RowLink href={`/s/${subAccountId}/broadcasts/${b.id}`} className="font-medium text-ink hover:underline">{b.name}</RowLink></td>
                    <td className={table.td}><Badge tone={tone}>{label}</Badge></td>
                    <td className={table.td}>{b.recipients || "—"}</td>
                    <td className={table.td}>{b.status === "draft" ? "—" : `${b.sentCount}${b.failedCount ? ` (${b.failedCount} failed)` : ""}`}</td>
                    <td className={`${table.td} text-muted`}>{when ? zoneTime(when, ctx.subAccount.timezone) : "—"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
