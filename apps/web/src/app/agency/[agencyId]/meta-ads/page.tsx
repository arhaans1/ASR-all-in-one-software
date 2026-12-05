import { listAgencyMetaLinks, listSubAccounts, metaConnectionStatus } from "@asr/core";
import Link from "next/link";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Card, CardBody, CardHeader, Field, PageHeader, table } from "@/components/ui";
import { asUser, requireAgency, startLoading } from "@/lib/session";
import { removeAgencyMetaAction, saveAgencyMetaAction } from "./actions";
import { LinkClientAccount } from "./link-row";

export const metadata = { title: "Meta Ads" };

export default async function AgencyMetaAdsPage({ params }: { params: Promise<{ agencyId: string }> }) {
  const { agencyId } = await params;
  // Started while the access check runs (RLS applies).
  const load = startLoading(
    asUser(async (tx) => ({
      status: await metaConnectionStatus(tx, agencyId),
      subs: await listSubAccounts(tx, agencyId),
      links: await listAgencyMetaLinks(tx, agencyId),
    })),
  );
  const ctx = await requireAgency(agencyId);
  const owner = ctx.role !== "staff";
  const { status, subs, links } = await load();
  const linkFor = (id: string) => links.find((l) => l.subAccountId === id);
  return (
    <>
      <PageHeader title="Meta Ads" description="Read-only Facebook and Instagram ad reporting for your clients, through your own Meta Business system user. Free; nothing is changed in any ad account." />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
        <Card className="h-fit">
          <CardHeader title="Agency connection" description={status ? `Connected (token ending ${status.tokenHint})` : "Not connected"} />
          <CardBody className="space-y-3 text-sm">
            {owner ? (
              <ActionForm action={saveAgencyMetaAction.bind(null, agencyId)} className="space-y-3">
                <Field label={status ? "Replace token" : "System user access token"} name="token" type="password" required autoComplete="off" hint="ads_read" />
                <Field label="App secret" name="appSecret" type="password" autoComplete="off" hint="only if your Meta app requires it" />
                <p className="text-xs text-muted">Meta Business Settings → System users → Add → Assign assets: the clients' ad accounts (View performance) → Generate new token with ads_read.</p>
                <SubmitButton size="sm">Check and save</SubmitButton>
              </ActionForm>
            ) : (
              <p className="text-muted">Only the agency owner can change the connection.</p>
            )}
            {owner && status ? (
              <ActionForm action={removeAgencyMetaAction.bind(null, agencyId)}>
                <SubmitButton variant="ghost" size="sm" className="text-danger">Disconnect</SubmitButton>
              </ActionForm>
            ) : null}
          </CardBody>
        </Card>
        <div className={table.wrap}>
          <table className={table.table}>
            <thead className={table.head}>
              <tr>
                <th className={table.th}>Client account</th>
                <th className={table.th}>Ad account</th>
                <th className={table.th} />
              </tr>
            </thead>
            <tbody>
              {subs.map((s) => {
                const l = linkFor(s.id);
                return (
                  <tr key={s.id} className={table.row}>
                    <td className={table.td}>
                      <Link href={`/s/${s.id}/meta-ads`} className="font-medium text-ink hover:underline">{s.name}</Link>
                    </td>
                    <td className={table.td}>
                      {l?.adAccountId ? (l.accountName ?? l.adAccountId) : <span className="text-muted">Not linked</span>}
                      {l?.tokenHint ? <span className="block text-xs text-muted">Client's own Meta connection</span> : null}
                    </td>
                    <td className={`${table.td} text-right`}>
                      {status && !l?.tokenHint ? <LinkClientAccount agencyId={agencyId} subAccountId={s.id} current={l?.adAccountId ?? null} /> : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </>
  );
}
