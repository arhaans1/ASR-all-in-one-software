import { canConnectAgencyAnalytics, GA_CREATE_URL, getAgencyGaConnection, googleAnalyticsEnabled, listAgencyGaLinks, listAgencyGaSync } from "@asr/core";
import { GaActionButton, GaPropertyPicker } from "@/components/google-analytics/property-picker";
import { RowLink } from "@/components/row-link";
import { Badge, buttonClass, Card, CardBody, CardHeader, PageHeader, table } from "@/components/ui";
import { asUser, requireAgencySection, startLoading } from "@/lib/session";
import { agencyGaPropertiesAction, assignGaPropertyAction, disconnectAgencyGaAction, unassignGaPropertyAction } from "./actions";

export const metadata = { title: "Google Analytics" };

const ago = (d: Date) => {
  const m = Math.round((Date.now() - d.getTime()) / 60_000);
  return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 48 * 60 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`;
};

/**
 * Agency → Google Analytics (docs/GOOGLE_ANALYTICS.md "Agency"): the agency's Google account (connected once) and every
 * client account's GA4 property, whether the agency assigned it or the client connected its own. Read as the person (RLS).
 */
export default async function AgencyGoogleAnalyticsPage({ params, searchParams }: { params: Promise<{ agencyId: string }>; searchParams: Promise<{ connect?: string; msg?: string }> }) {
  const { agencyId } = await params;
  const sp = await searchParams;
  const load = startLoading(
    asUser(async (tx) => ({ connection: await getAgencyGaConnection(tx, agencyId), clients: await listAgencyGaLinks(tx, agencyId), sync: await listAgencyGaSync(tx, agencyId) })),
  );
  const ctx = await requireAgencySection(agencyId, "google_analytics");
  const canConnect = canConnectAgencyAnalytics(ctx);
  const { connection, clients, sync } = await load();
  const enabled = googleAnalyticsEnabled();
  const linkedCount = clients.filter((c) => c.link?.propertyId).length;
  return (
    <>
      <PageHeader title="Google Analytics" description="Connect the agency's Google account once, then give each client account one of its GA4 properties. Clients can also connect their own." />
      {sp.connect ? (
        <p role="status" className={`mb-4 rounded-lg px-3 py-2 text-sm ${sp.connect === "error" ? "bg-danger/10 text-danger" : "bg-brand-soft text-ink"}`}>
          {sp.connect === "ok" ? "The agency's Google account is connected." : sp.connect === "cancelled" ? "Connecting was cancelled." : sp.msg || "Couldn't connect Google Analytics. Please try again."}
        </p>
      ) : null}

      <Card className="mb-6" data-ga-agency-connection="">
        <CardHeader
          title="Agency's Google account"
          description="Read-only access to every GA4 property this Google account can see (Viewer or more). Nothing is created or changed in Google Analytics."
        />
        <CardBody className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          {connection ? (
            <p className="text-sm text-ink">
              Connected{connection.googleEmail ? <> as <b>{connection.googleEmail}</b></> : null}
            </p>
          ) : (
            <p className="text-sm text-muted">Not connected.</p>
          )}
          {canConnect ? (
            <div className="flex flex-wrap gap-2">
              {enabled ? (
                <a href={`/api/google-analytics/start?agency=${agencyId}`} className={buttonClass(connection ? "secondary" : "primary", "sm")} data-ga-agency-connect="">
                  {connection ? "Reconnect" : "Connect Google Analytics"}
                </a>
              ) : (
                <span className="text-xs text-muted">Google Analytics isn&apos;t set up on this app yet.</span>
              )}
              {connection ? (
                <GaActionButton run={disconnectAgencyGaAction.bind(null, agencyId)} confirm="Disconnect the agency's Google account? Properties assigned with it stay linked but stop updating." done="Disconnected.">
                  Disconnect
                </GaActionButton>
              ) : null}
            </div>
          ) : (
            <p className="text-xs text-muted">Ask your agency owner for the Connect Google Analytics permission.</p>
          )}
        </CardBody>
      </Card>

      <Card data-ga-agency-clients="">
        <CardHeader
          title="Client accounts"
          description={`${linkedCount} of ${clients.length} have a GA4 property. A client without one can create a free property at analytics.google.com, then connect it from Reporting → Google Analytics.`}
          actions={
            <a href={GA_CREATE_URL} target="_blank" rel="noreferrer" className="text-sm font-medium text-brand hover:underline">
              Create a GA4 property
            </a>
          }
        />
        <div className="overflow-x-auto">
          <table className={`${table.table} ${table.stack}`}>
            <thead className={table.head}>
              <tr>
                <th className={table.th}>Client account</th>
                <th className={table.th}>GA4 property</th>
                <th className={table.th}>Connection</th>
                <th className={table.th}>Updated</th>
                <th className={table.th}>
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {clients.map((c) => {
                const l = c.link;
                const s = sync.get(c.subAccountId);
                const own = l?.source === "client";
                return (
                  <tr data-click-row="" key={c.subAccountId} className={table.row}>
                    <td className={table.td} data-main="">
                      <RowLink href={`/s/${c.subAccountId}/reporting/google-analytics`} className="font-medium text-ink hover:text-brand">
                        {c.name}
                      </RowLink>
                    </td>
                    <td className={table.td} data-label="Property">
                      {l?.propertyId ? (
                        <>
                          <span className="block text-ink">{l.propertyName ?? l.propertyId}</span>
                          <span className="block text-xs text-muted">{l.measurementId ?? "No web stream"} · {l.propertyId}</span>
                        </>
                      ) : own ? (
                        <span className="text-muted">Connected, no property picked</span>
                      ) : (
                        <span className="text-muted">No property</span>
                      )}
                    </td>
                    <td className={table.td} data-label="Connection">
                      {l ? <Badge tone={own ? "success" : "neutral"}>{own ? `Client's own${l.googleEmail ? ` (${l.googleEmail})` : ""}` : "Agency"}</Badge> : <Badge>None</Badge>}
                    </td>
                    <td className={`${table.td} text-xs`} data-label="Updated">
                      {s?.error ? <span className="text-danger">{s.error}</span> : s?.syncedAt ? <span className="text-muted">{ago(s.syncedAt)}</span> : l?.propertyId ? <span className="text-muted">Syncing…</span> : "—"}
                    </td>
                    <td className={table.td} data-actions="">
                      {canConnect && connection ? (
                        <div className="flex flex-wrap justify-end gap-2">
                          {own ? null : (
                            <GaPropertyPicker load={agencyGaPropertiesAction.bind(null, agencyId)} link={assignGaPropertyAction.bind(null, agencyId, c.subAccountId)} current={l?.propertyId} label={l?.propertyId ? "Change" : "Assign property"} variant="secondary" />
                          )}
                          {l?.propertyId && !own ? (
                            <GaActionButton run={unassignGaPropertyAction.bind(null, agencyId, c.subAccountId)} confirm={`Unlink ${l.propertyName ?? "this property"} from ${c.name}? Its stored numbers are removed.`} done="Unlinked.">
                              Unlink
                            </GaActionButton>
                          ) : null}
                        </div>
                      ) : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Card>
    </>
  );
}
